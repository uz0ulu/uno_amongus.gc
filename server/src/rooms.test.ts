import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  AUTOPILOT_DELAY_MS,
  DEFAULT_AVATAR,
  autopilotDueAt,
  createRng,
  nextWakeAt,
  roundInProgress,
} from "@gc/shared";
import { afterEach, describe, expect, it } from "vitest";
import { type ChatMessage, Store } from "./db.js";
import {
  CHAT_HISTORY_LIMIT,
  CHAT_RATE_LIMIT,
  IDLE_ROOM_MS,
  RESTART_GRACE_MS,
  RoomManager,
  parseAction,
} from "./rooms.js";

type Manager = RoomManager;

const T0 = 1_700_000_000_000;
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(file = ":memory:", seed = 1) {
  let now = T0;
  const store = new Store(file);
  const manager = new RoomManager({ store, rng: createRng(seed), now: () => now, timers: false });
  const changes: string[] = [];
  const chats: ChatMessage[] = [];
  const closed: string[] = [];
  manager.setListeners({
    onChange: (c) => changes.push(c),
    onChat: (_c, m) => chats.push(m),
    onClosed: (c) => closed.push(c),
  });
  return {
    store,
    manager,
    changes,
    chats,
    closed,
    clock: {
      get now() {
        return now;
      },
      set(t: number) {
        now = t;
      },
      advance(ms: number) {
        now += ms;
      },
    },
  };
}

function tempDb(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "gc-test-"));
  tempDirs.push(dir);
  return path.join(dir, "test.sqlite");
}

function expectCode(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (err) {
    expect((err as { code?: string }).code).toBe(code);
    return;
  }
  throw new Error(`Expected error ${code}`);
}

/** Host + one friend, both connected. */
function lobby(manager: Manager) {
  const host = manager.createRoom("Alex", DEFAULT_AVATAR);
  manager.connect(host.code, host.playerId);
  const maya = manager.joinRoom(host.code, "Maya", { ...DEFAULT_AVATAR, hairStyle: "bun" });
  manager.connect(host.code, maya.playerId);
  return { code: host.code, host, maya };
}

/** Plays whoever's turn it is using the current player's legal move (via the autopilot). */
function runUntilRoundEnds(manager: Manager, code: string, clock: { set(t: number): void }) {
  let guard = 0;
  while (roundInProgress(manager.sessionOf(code)!)) {
    if (guard++ > 50_000) throw new Error("round did not finish");
    const at = nextWakeAt(manager.sessionOf(code)!);
    if (at === null) throw new Error("nothing scheduled: a connected human is blocking");
    clock.set(at);
    manager.tickRoom(code);
  }
}

describe("creating and joining rooms", () => {
  it("creates a room with the creator as host", () => {
    const { manager } = setup();
    const joined = manager.createRoom("  Alex ", DEFAULT_AVATAR);
    expect(joined.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(joined.token.length).toBeGreaterThanOrEqual(40);
    const view = manager.viewFor(joined.code, joined.playerId);
    expect(view.hostId).toBe(joined.playerId);
    expect(view.members).toHaveLength(1);
    expect(view.members[0]).toMatchObject({ name: "Alex", isHost: true, isBot: false, waiting: false });
  });

  it("rejects empty names", () => {
    const { manager } = setup();
    expectCode(() => manager.createRoom("   ", DEFAULT_AVATAR), "invalid_name");
    const { code } = lobby(manager);
    expectCode(() => manager.joinRoom(code, "", DEFAULT_AVATAR), "invalid_name");
  });

  it("joins by code, case- and space-insensitive", () => {
    const { manager } = setup();
    const host = manager.createRoom("Alex", DEFAULT_AVATAR);
    const typed = `${host.code.slice(0, 3).toLowerCase()} ${host.code.slice(3).toLowerCase()}`;
    const maya = manager.joinRoom(typed, "Maya", null);
    expect(maya.code).toBe(host.code);
    expect(manager.viewFor(host.code, host.playerId).members.map((m) => m.name)).toEqual(["Alex", "Maya"]);
  });

  it("reports unknown rooms", () => {
    const { manager } = setup();
    expectCode(() => manager.joinRoom("ZZZZZZ", "Maya", null), "room_not_found");
    expectCode(() => manager.joinRoom(42, "Maya", null), "room_not_found");
  });

  it("sanitizes avatars", () => {
    const { manager } = setup();
    const host = manager.createRoom("Alex", { hairStyle: "mohawk", extra: "cap" });
    const avatar = manager.viewFor(host.code, host.playerId).members[0]!.avatar;
    expect(avatar.hairStyle).toBe(DEFAULT_AVATAR.hairStyle);
    expect(avatar.extra).toBe("cap");
  });

  it("caps rooms at 10 players", () => {
    const { manager } = setup();
    const { code, host } = lobby(manager);
    for (let i = 0; i < 8; i++) manager.addBot(code, host.playerId);
    expectCode(() => manager.joinRoom(code, "Eleven", null), "room_full");
    expectCode(() => manager.addBot(code, host.playerId), "room_full");
  });
});

describe("resuming a seat", () => {
  it("returns the same player for a valid token", () => {
    const { manager } = setup();
    const { code, maya } = lobby(manager);
    expect(manager.resume(code.toLowerCase(), maya.token)).toEqual({ code, playerId: maya.playerId });
  });

  it("rejects wrong tokens and the wrong room", () => {
    const { manager } = setup();
    const a = lobby(manager);
    const b = lobby(manager);
    expectCode(() => manager.resume(a.code, "not-a-token"), "invalid_session");
    expectCode(() => manager.resume(a.code, b.maya.token), "invalid_session");
    expectCode(() => manager.resume(a.code, ""), "invalid_session");
    expectCode(() => manager.resume(undefined, a.maya.token), "invalid_session");
  });

  it("stops working after the player leaves", () => {
    const { manager } = setup();
    const { code, maya } = lobby(manager);
    manager.leave(code, maya.playerId);
    expectCode(() => manager.resume(code, maya.token), "invalid_session");
  });

  it("never stores the token itself", () => {
    const file = tempDb();
    const { manager, store } = setup(file);
    const { maya } = lobby(manager);
    store.close();
    const dir = path.dirname(file);
    const raw = readdirSync(dir)
      .map((f) => readFileSync(path.join(dir, f)).toString("latin1"))
      .join("");
    expect(raw).toContain("Maya");
    expect(raw).not.toContain(maya.token);
  });
});

describe("host controls", () => {
  it("only the host can add bots, change settings and start", () => {
    const { manager } = setup();
    const { code, maya } = lobby(manager);
    expectCode(() => manager.addBot(code, maya.playerId), "not_host");
    expectCode(() => manager.updateSettings(code, maya.playerId, { turnTimer: 15 }), "not_host");
    expectCode(() => manager.start(code, maya.playerId), "not_host");
    expectCode(() => manager.addBot(code, "stranger"), "not_member");
  });

  it("names bots Bot 1, Bot 2… and reuses freed names", () => {
    const { manager } = setup();
    const { code, host } = lobby(manager);
    const b1 = manager.addBot(code, host.playerId);
    manager.addBot(code, host.playerId);
    const names = () => manager.viewFor(code, host.playerId).members.filter((m) => m.isBot).map((m) => m.name);
    expect(names()).toEqual(["Bot 1", "Bot 2"]);
    manager.removeBot(code, host.playerId, b1);
    manager.addBot(code, host.playerId);
    expect(names()).toEqual(["Bot 2", "Bot 1"]);
    expectCode(() => manager.removeBot(code, host.playerId, host.playerId), "bot_not_found");
  });

  it("applies turn timer and bot difficulty settings", () => {
    const { manager } = setup();
    const { code, host } = lobby(manager);
    manager.addBot(code, host.playerId);
    manager.updateSettings(code, host.playerId, { turnTimer: 30, botDifficulty: "hard" });
    const view = manager.viewFor(code, host.playerId);
    expect(view.session.settings).toEqual({ turnTimer: 30, botDifficulty: "hard" });
    expect(view.members.find((m) => m.isBot)!.difficulty).toBe("hard");
    expectCode(() => manager.updateSettings(code, host.playerId, { turnTimer: 45 }), "invalid_setting");
  });

  it("keeps a bot dealt into the round until it ends", () => {
    const { manager } = setup();
    const { code, host } = lobby(manager);
    const bot = manager.addBot(code, host.playerId);
    manager.start(code, host.playerId);
    expectCode(() => manager.removeBot(code, host.playerId, bot), "round_in_progress");
  });

  it("needs two players to start", () => {
    const { manager } = setup();
    const host = manager.createRoom("Alex", null);
    expectCode(() => manager.start(host.code, host.playerId), "not_enough_players");
  });

  it("passes the host role on when the host leaves", () => {
    const { manager } = setup();
    const { code, host, maya } = lobby(manager);
    manager.leave(code, host.playerId);
    const view = manager.viewFor(code, maya.playerId);
    expect(view.hostId).toBe(maya.playerId);
    expect(view.members.map((m) => m.name)).toEqual(["Maya"]);
  });

  it("closes the room when the last human leaves", () => {
    const { manager, store, closed } = setup();
    const { code, host, maya } = lobby(manager);
    manager.addBot(code, host.playerId);
    manager.leave(code, maya.playerId);
    manager.leave(code, host.playerId);
    expect(manager.hasRoom(code)).toBe(false);
    expect(store.roomExists(code)).toBe(false);
    expect(closed).toEqual([code]);
  });
});

describe("profiles and ready state", () => {
  it("renames the seat everywhere and updates the avatar", () => {
    const { manager } = setup();
    const { code, maya } = lobby(manager);
    manager.updateProfile(code, maya.playerId, { name: "Maya B", avatar: { ...DEFAULT_AVATAR, extra: "beanie" } });
    const me = manager.viewFor(code, maya.playerId).members.find((m) => m.id === maya.playerId)!;
    expect(me.name).toBe("Maya B");
    expect(me.avatar.extra).toBe("beanie");
    expect(manager.sessionOf(code)!.seats.find((s) => s.id === maya.playerId)!.name).toBe("Maya B");
    expectCode(() => manager.updateProfile(code, maya.playerId, { name: " " }), "invalid_name");
  });

  it("tracks ready and clears it when a round starts", () => {
    const { manager } = setup();
    const { code, host, maya } = lobby(manager);
    manager.setReady(code, maya.playerId, true);
    expect(manager.viewFor(code, host.playerId).members[1]!.ready).toBe(true);
    manager.start(code, host.playerId);
    expect(manager.viewFor(code, host.playerId).members[1]!.ready).toBe(false);
  });
});

describe("playing", () => {
  it("accepts moves only from the player whose turn it is", () => {
    const { manager } = setup();
    const { code, host, maya } = lobby(manager);
    manager.start(code, host.playerId);
    const session = manager.sessionOf(code)!;
    const current = session.game!.players[session.game!.turn]!.id;
    const other = current === host.playerId ? maya.playerId : host.playerId;
    expectCode(() => manager.play(code, other, "draw", undefined), "not_your_turn");
    manager.play(code, current, "draw", undefined);
    const after = manager.sessionOf(code)!.game!;
    // Drawing either ends the turn or leaves a drawn wild waiting for its color.
    expect(after.turnSeq > 0 || after.forcedCardId !== null).toBe(true);
  });

  it("rejects malformed moves", () => {
    expectCode(() => parseAction("p", "play", {}), "invalid_action");
    expectCode(() => parseAction("p", "play", { cardId: "c1", color: "purple" }), "invalid_action");
    expectCode(() => parseAction("p", "play", { cardId: "c1", targetId: 5 }), "invalid_action");
    expectCode(() => parseAction("p", "explode", {}), "invalid_action");
    expect(parseAction("p", "play", { cardId: "c1", color: "red", declareLastCard: true, playerId: "evil" })).toEqual({
      type: "play",
      playerId: "p",
      cardId: "c1",
      color: "red",
      declareLastCard: true,
    });
    expect(parseAction("p", "lastCard", null)).toEqual({ type: "callLastCard", playerId: "p" });
  });

  it("sends each player only their own hand", () => {
    const { manager } = setup();
    const { code, host, maya } = lobby(manager);
    manager.addBot(code, host.playerId);
    manager.start(code, host.playerId);
    const game = manager.sessionOf(code)!.game!;
    for (const viewer of [host.playerId, maya.playerId]) {
      const text = JSON.stringify(manager.viewFor(code, viewer));
      for (const p of game.players) {
        for (const c of p.hand) {
          if (p.id === viewer) expect(text).toContain(`"${c.id}"`);
          else expect(text).not.toContain(`"${c.id}"`);
        }
      }
      for (const c of game.drawPile) expect(text).not.toContain(`"${c.id}"`);
    }
  });

  it("seats late arrivals at the next round and counts session wins", () => {
    const { manager, clock } = setup();
    const { code, host, maya } = lobby(manager);
    manager.addBot(code, host.playerId);
    manager.start(code, host.playerId);
    const late = manager.joinRoom(code, "Jordan", null);
    expect(manager.viewFor(code, late.playerId).members.at(-1)).toMatchObject({ name: "Jordan", waiting: true });
    expect(manager.viewFor(code, late.playerId).session.game!.hand).toHaveLength(0);

    // Humans step away: the autopilot finishes the round for everyone.
    manager.disconnect(code, host.playerId);
    manager.disconnect(code, maya.playerId);
    runUntilRoundEnds(manager, code, clock);
    let view = manager.viewFor(code, host.playerId);
    expect(view.members.reduce((n, m) => n + m.wins, 0)).toBe(1);

    manager.connect(code, host.playerId);
    manager.start(code, host.playerId);
    view = manager.viewFor(code, late.playerId);
    expect(view.members.map((m) => m.name)).toEqual(["Alex", "Maya", "Bot 1", "Jordan"]);
    expect(view.members.every((m) => !m.waiting)).toBe(true);
    expect(view.session.game!.hand).toHaveLength(7);
  });

  it("keeps the seat of a player who leaves mid-round, then frees it", () => {
    const { manager, clock } = setup();
    const { code, host, maya } = lobby(manager);
    manager.addBot(code, host.playerId);
    manager.start(code, host.playerId);
    manager.leave(code, maya.playerId);
    expect(manager.viewFor(code, host.playerId).members.map((m) => m.name)).toEqual(["Alex", "Maya", "Bot 1"]);

    manager.disconnect(code, host.playerId);
    runUntilRoundEnds(manager, code, clock);
    manager.connect(code, host.playerId);
    manager.start(code, host.playerId);
    expect(manager.viewFor(code, host.playerId).members.map((m) => m.name)).toEqual(["Alex", "Bot 1"]);
  });
});

describe("autopilot and timers", () => {
  it("covers a disconnected player after the autopilot delay", () => {
    const { manager, clock } = setup();
    const { code, host, maya } = lobby(manager);
    manager.start(code, host.playerId);
    const game = manager.sessionOf(code)!.game!;
    const current = game.players[game.turn]!.id;
    manager.disconnect(code, current);
    expect(manager.viewFor(code, maya.playerId).members.find((m) => m.id === current)!.connected).toBe(false);

    clock.advance(AUTOPILOT_DELAY_MS - 1);
    manager.tickRoom(code);
    expect(manager.sessionOf(code)!.game!.turnSeq).toBe(0);
    clock.advance(1);
    manager.tickRoom(code);
    const after = manager.sessionOf(code)!.game!;
    expect(after.turnSeq > 0 || after.forcedCardId !== null).toBe(true);
  });

  it("only marks a player disconnected when their last socket closes", () => {
    const { manager } = setup();
    const { code, maya } = lobby(manager);
    manager.connect(code, maya.playerId); // second tab
    manager.disconnect(code, maya.playerId);
    expect(manager.sessionOf(code)!.seats[1]!.connected).toBe(true);
    manager.disconnect(code, maya.playerId);
    expect(manager.sessionOf(code)!.seats[1]!.connected).toBe(false);
  });

  it("plays a whole round of bots once the host steps away", () => {
    const { manager, clock } = setup();
    const host = manager.createRoom("Alex", null);
    manager.connect(host.code, host.playerId);
    for (let i = 0; i < 9; i++) manager.addBot(host.code, host.playerId);
    manager.start(host.code, host.playerId);
    manager.disconnect(host.code, host.playerId);
    runUntilRoundEnds(manager, host.code, clock);
    const view = manager.viewFor(host.code, host.playerId);
    expect(view.members).toHaveLength(10);
    expect(view.members.reduce((n, m) => n + m.wins, 0)).toBe(1);
  });

  it("hands an idle player's turn to a bot when the timer expires", () => {
    const { manager, clock } = setup();
    const { code, host } = lobby(manager);
    manager.updateSettings(code, host.playerId, { turnTimer: 15 });
    manager.start(code, host.playerId);
    expect(manager.viewFor(code, host.playerId).session.turnDeadline).toBe(T0 + 15_000);
    clock.advance(15_000);
    manager.tickRoom(code);
    const game = manager.sessionOf(code)!.game!;
    expect(game.turnSeq > 0 || game.forcedCardId !== null).toBe(true);
  });
});

describe("chat", () => {
  it("broadcasts sanitized messages and keeps history", () => {
    const { manager, chats } = setup();
    const { code, host, maya } = lobby(manager);
    manager.chat(code, maya.playerId, "  No   way! ");
    manager.chat(code, host.playerId, "omg!");
    expect(chats.map((m) => [m.name, m.text])).toEqual([
      ["Maya", "No way!"],
      ["Alex", "omg!"],
    ]);
    expect(manager.chatHistory(code).map((m) => m.text)).toEqual(["No way!", "omg!"]);
    expectCode(() => manager.chat(code, maya.playerId, "   "), "invalid_message");
    expectCode(() => manager.chat(code, "stranger", "hi"), "not_member");
  });

  it("rate-limits each player", () => {
    const { manager, clock } = setup();
    const { code, maya, host } = lobby(manager);
    for (let i = 0; i < CHAT_RATE_LIMIT.count; i++) manager.chat(code, maya.playerId, `m${i}`);
    expectCode(() => manager.chat(code, maya.playerId, "one more"), "chat_rate_limited");
    manager.chat(code, host.playerId, "others are unaffected");
    clock.advance(CHAT_RATE_LIMIT.windowMs);
    manager.chat(code, maya.playerId, "later");
  });

  it("returns the latest messages in order", () => {
    const { manager, clock } = setup();
    const { code, maya } = lobby(manager);
    for (let i = 0; i < CHAT_HISTORY_LIMIT + 10; i++) {
      clock.advance(CHAT_RATE_LIMIT.windowMs);
      manager.chat(code, maya.playerId, `msg ${i}`);
    }
    const history = manager.chatHistory(code);
    expect(history).toHaveLength(CHAT_HISTORY_LIMIT);
    expect(history[0]!.text).toBe("msg 10");
    expect(history.at(-1)!.text).toBe(`msg ${CHAT_HISTORY_LIMIT + 9}`);
  });
});

describe("server restart", () => {
  it("restores rooms, seats, hands, session wins, chat and tokens", () => {
    const file = tempDb();
    const first = setup(file, 3);
    const { code, host, maya } = lobby(first.manager);
    first.manager.addBot(code, host.playerId);
    first.manager.chat(code, maya.playerId, "good luck");
    first.manager.start(code, host.playerId);
    first.manager.disconnect(code, host.playerId);
    first.manager.disconnect(code, maya.playerId);
    runUntilRoundEnds(first.manager, code, first.clock);
    first.manager.connect(code, host.playerId);
    first.manager.connect(code, maya.playerId);
    first.manager.start(code, host.playerId);
    const before = first.manager.sessionOf(code)!;
    const hostView = first.manager.viewFor(code, host.playerId);
    first.manager.close();
    first.store.close();

    const second = setup(file, 4);
    second.clock.set(first.clock.now);
    second.manager.load();

    const after = second.manager.sessionOf(code)!;
    expect(after.game).toEqual(before.game);
    expect(after.seats.map((s) => [s.id, s.name, s.wins])).toEqual(before.seats.map((s) => [s.id, s.name, s.wins]));
    expect(second.manager.resume(code, maya.token).playerId).toBe(maya.playerId);
    expect(second.manager.resume(code, host.token).playerId).toBe(host.playerId);
    expect(second.manager.chatHistory(code).map((m) => m.text)).toEqual(["good luck"]);
    expect(second.manager.viewFor(code, host.playerId).session.game).toEqual(hostView.session.game);
    expect(second.manager.viewFor(code, host.playerId).hostId).toBe(host.playerId);
  });

  it("gives players time to reconnect before the autopilot covers them", () => {
    const file = tempDb();
    const first = setup(file);
    const { code, host } = lobby(first.manager);
    first.manager.start(code, host.playerId);
    first.manager.close();
    first.store.close();

    const second = setup(file);
    second.clock.set(T0 + 60_000);
    second.manager.load();
    const session = second.manager.sessionOf(code)!;
    expect(session.seats.every((s) => !s.connected)).toBe(true);
    expect(autopilotDueAt(session)).toBe(T0 + 60_000 + RESTART_GRACE_MS + AUTOPILOT_DELAY_MS);

    const current = session.game!.players[session.game!.turn]!.id;
    second.manager.connect(code, current);
    expect(autopilotDueAt(second.manager.sessionOf(code)!)).toBeNull();
  });
});

describe("cleanup", () => {
  it("removes rooms idle for a day with nobody connected", () => {
    const { manager, clock, store } = setup();
    const busy = lobby(manager);
    const idle = manager.createRoom("Gone", null);
    clock.advance(IDLE_ROOM_MS + 1);
    expect(manager.cleanupIdleRooms()).toBe(1);
    expect(store.roomExists(idle.code)).toBe(false);
    expect(manager.hasRoom(busy.code)).toBe(true);
  });
});
