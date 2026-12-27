/**
 * Rules audit through the multiplayer backend.
 *
 * Each scenario injects an exact, deterministic game state into a real room, plays the
 * card through RoomManager (the same path socket events take), then checks both the
 * authoritative state and every player's personal view, so hands, turn indicator,
 * direction, top card and stack stay in sync with the server.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DEFAULT_AVATAR, type GameState, LAST_CARD_CATCH_MS, LAST_CARD_PENALTY, LAST_CARD_PROTECT_MS, createRng } from "@gc/shared";
import { Server } from "socket.io";
import { io as connect } from "socket.io-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type StateSpec, blues, colored, makeState, num, wild } from "../../shared/src/testing.js";
import { Store } from "./db.js";
import { RoomManager, type RoomView } from "./rooms.js";
import { attachSockets } from "./socket.js";

const T0 = 1_700_000_000_000;

/** A started room with `players` connected humans, and helpers to drive it. */
function table(players: number) {
  let now = T0;
  const store = new Store(":memory:");
  const manager = new RoomManager({ store, rng: createRng(7), now: () => now, timers: false });
  const host = manager.createRoom("P0", DEFAULT_AVATAR);
  manager.connect(host.code, host.playerId);
  for (let i = 1; i < players; i++) {
    const joined = manager.joinRoom(host.code, `P${i}`, DEFAULT_AVATAR);
    manager.connect(host.code, joined.playerId);
  }
  const code = host.code;
  manager.start(code, host.playerId);
  const ids = manager.sessionOf(code)!.game!.players.map((p) => p.id);

  const raw = () => manager.sessionOf(code)!.game!;
  const inject = (spec: StateSpec) => {
    const state = makeState(spec);
    state.players.forEach((p, i) => (p.id = ids[i]!));
    (manager.sessionOf(code) as { game: GameState }).game = state;
  };
  const view = (i: number) => manager.viewFor(code, ids[i]!).session.game!;
  const play = (i: number, cardId: string, extra: object = {}) =>
    manager.play(code, ids[i]!, "play", { cardId, ...extra });
  const draw = (i: number) => manager.play(code, ids[i]!, "draw", {});
  const turn = () => ids.indexOf(raw().players[raw().turn]!.id);

  /** Every player's view agrees with the authoritative state. */
  const expectSynced = () => {
    const g = raw();
    for (const [i, id] of ids.entries()) {
      const v = view(i);
      expect(v.hand.map((c) => c.id)).toEqual(g.players[i]!.hand.map((c) => c.id));
      expect(v.seats.map((s) => s.cardCount)).toEqual(g.players.map((p) => p.hand.length));
      expect(v.seats.map((s) => s.eliminated)).toEqual(g.players.map((p) => p.eliminated));
      expect(v.topCard.id).toBe(g.discardPile.at(-1)!.id);
      expect(v.turnPlayerId).toBe(g.players[g.turn]!.id);
      expect(v.direction).toBe(g.direction);
      expect(v.stack).toBe(g.stack);
      expect(v.currentColor).toBe(g.currentColor);
      expect(v.winnerId).toBe(g.winnerId);
      // Nobody sees another player's cards.
      const others = g.players.filter((p) => p.id !== id).flatMap((p) => p.hand.map((c) => c.id));
      expect(JSON.stringify(v).match(new RegExp(others.join("|") || "^$", "g"))).toBeNull();
    }
  };

  return {
    manager,
    code,
    ids,
    raw,
    inject,
    view,
    play,
    draw,
    turn,
    expectSynced,
    advance: (ms: number) => (now += ms),
    close: () => {
      manager.close();
      store.close();
    },
  };
}

const spare = () => blues(3); // never matches a red 5
let open: { close(): void }[] = [];
afterEach(() => {
  for (const t of open) t.close();
  open = [];
});
const make = (players: number) => {
  const t = table(players);
  open.push(t);
  return t;
};

function expectRejected(fn: () => void, code: string) {
  expect(fn).toThrow(expect.objectContaining({ code }));
}

describe("rules audit through the room server", () => {
  it("number matching: same color or same number only", () => {
    const t = make(3);
    const red2 = num("red", 2);
    const blue5 = num("blue", 5);
    const green7 = num("green", 7);
    t.inject({ hands: [[red2, blue5, green7, ...spare()], spare(), spare()] });
    expectRejected(() => t.play(0, green7.id), "illegal_card");
    t.play(0, blue5.id); // same number
    expect(t.raw().currentColor).toBe("blue");
    expect(t.turn()).toBe(1);
    t.expectSynced();
  });

  it("Skip: the next player loses their turn", () => {
    const t = make(4);
    const skip = colored("skip", "red");
    t.inject({ hands: [[skip, ...spare()], spare(), spare(), spare()] });
    t.play(0, skip.id);
    expect(t.turn()).toBe(2);
    t.expectSynced();
  });

  it("Reverse changes the real next player and the rotation that follows", () => {
    const t = make(4);
    const rev = colored("reverse", "red");
    const red3 = num("red", 3);
    const red4 = num("red", 4);
    t.inject({ hands: [[rev, ...spare()], [red4, ...spare()], [num("red", 9), ...spare()], [red3, ...spare()]] });
    t.play(0, rev.id);
    expect(t.raw().direction).toBe(-1);
    expect(t.turn()).toBe(3); // previous seat, not seat 1
    t.expectSynced();
    expectRejected(() => t.play(1, red4.id), "not_your_turn");
    t.play(3, red3.id);
    expect(t.turn()).toBe(2); // keeps going counterclockwise
    t.expectSynced();
  });

  it("Reverse with two players gives the same player another turn", () => {
    const t = make(2);
    const rev = colored("reverse", "red");
    t.inject({ hands: [[rev, ...spare()], spare()] });
    t.play(0, rev.id);
    expect(t.turn()).toBe(0);
    expect(t.raw().direction).toBe(-1);
    t.expectSynced();
  });

  it("+2 and +4 stack equal-or-higher in any color; lower is refused; the taker draws the total", () => {
    const t = make(3);
    const plus2 = colored("draw2", "red");
    const plus4 = colored("draw4", "blue");
    const plus2b = colored("draw2", "green");
    const before = spare();
    t.inject({ hands: [[plus2, ...spare()], [plus4, ...spare()], [plus2b, ...before]] });
    t.play(0, plus2.id);
    expect(t.raw().stack).toBe(2);
    t.play(1, plus4.id); // higher, another color
    expect(t.raw().stack).toBe(6);
    expectRejected(() => t.play(2, plus2b.id), "illegal_card"); // +2 below the +4 minimum
    t.draw(2);
    expect(t.raw().players[2]!.hand).toHaveLength(1 + before.length + 6);
    expect(t.raw().stack).toBe(0);
    expect(t.turn()).toBe(0);
    t.expectSynced();
  });

  it("Wild: the chosen color becomes the color to match", () => {
    const t = make(3);
    const w = wild("wild");
    t.inject({ hands: [[w, ...spare()], [num("green", 1), num("red", 2), ...spare()], spare()] });
    expectRejected(() => t.play(0, w.id), "color_required");
    t.play(0, w.id, { color: "green" });
    expect(t.raw().currentColor).toBe("green");
    expect(t.view(1).currentColor).toBe("green");
    t.expectSynced();
  });

  it("Wild Reverse +4: adds 4, reverses, and aims the stack at the previous player", () => {
    const t = make(4);
    const recoil = wild("recoil4");
    t.inject({ hands: [[recoil, ...spare()], spare(), spare(), spare()] });
    t.play(0, recoil.id, { color: "blue" });
    expect(t.raw().stack).toBe(4);
    expect(t.raw().direction).toBe(-1);
    expect(t.turn()).toBe(3);
    t.expectSynced();
  });

  it("Wild +6 and Wild +10 escalate a stack and only higher-or-equal draws can follow", () => {
    const t = make(3);
    const six = wild("surge6");
    const ten = wild("avalanche10");
    const plus4 = colored("draw4", "red");
    t.inject({ hands: [[six, ...spare()], [ten, ...spare()], [plus4, ...spare()]] });
    t.play(0, six.id, { color: "red" });
    expect(t.raw().stack).toBe(6);
    t.play(1, ten.id, { color: "red" });
    expect(t.raw().stack).toBe(16);
    expectRejected(() => t.play(2, plus4.id), "illegal_card");
    t.expectSynced();
  });

  it("Shield cancels the entire accumulated penalty", () => {
    const t = make(3);
    const shield = colored("shield", "yellow");
    const hand = [shield, ...spare()];
    t.inject({ hands: [spare(), hand, spare()], turn: 1, stack: 16, stackMin: 10, top: wild("avalanche10"), color: "red" });
    t.play(1, shield.id);
    expect(t.raw().stack).toBe(0);
    expect(t.raw().players[1]!.hand).toHaveLength(hand.length - 1); // drew nothing
    expect(t.raw().currentColor).toBe("yellow");
    expect(t.turn()).toBe(2);
    t.expectSynced();
  });

  it("Sweep discards every other card of its color", () => {
    const t = make(3);
    const sweep = colored("sweep", "red");
    const keep = [num("blue", 1), num("green", 2)];
    t.inject({ hands: [[sweep, num("red", 1), num("red", 8), colored("skip", "red"), ...keep], spare(), spare()] });
    t.play(0, sweep.id);
    expect(t.raw().players[0]!.hand.map((c) => c.id)).toEqual(keep.map((c) => c.id));
    expect(t.raw().discardPile.at(-1)!.id).toBe(sweep.id);
    t.expectSynced();
  });

  it("Relay passes a stack on unchanged", () => {
    const t = make(3);
    const relay = wild("relay");
    t.inject({ hands: [[relay, ...spare()], spare(), spare()], stack: 6, stackMin: 6, top: wild("surge6") });
    t.play(0, relay.id, { color: "green" });
    expect(t.raw().stack).toBe(6);
    expect(t.turn()).toBe(1);
    t.expectSynced();
  });

  it("Relay outside a stack swaps one random card with the chosen player", () => {
    const t = make(3);
    const relay = wild("relay");
    const mine = [num("blue", 1), num("blue", 2)];
    const theirs = [num("green", 3), num("green", 4), num("green", 6)];
    t.inject({ hands: [[relay, ...mine], spare(), theirs] });
    expectRejected(() => t.play(0, relay.id, { color: "blue" }), "target_required");
    t.play(0, relay.id, { color: "blue", targetId: t.ids[2] });
    const after = t.raw().players;
    expect(after[0]!.hand).toHaveLength(2);
    expect(after[2]!.hand).toHaveLength(3);
    const myIds = after[0]!.hand.map((c) => c.id);
    expect(myIds.filter((id) => theirs.some((c) => c.id === id))).toHaveLength(1);
    expect(after[2]!.hand.filter((c) => mine.some((m) => m.id === c.id))).toHaveLength(1);
    t.expectSynced();
  });

  it("Draw: one card per press, the turn stays, a playable draw must be played manually", () => {
    const t = make(3);
    const hand = spare();
    const red7 = num("red", 7);
    t.inject({ hands: [hand, spare(), spare()], draw: [num("blue", 1), red7, num("blue", 2)] });
    t.draw(0); // blue 1: not playable
    expect(t.raw().players[0]!.hand).toHaveLength(hand.length + 1);
    expect(t.turn()).toBe(0);
    expect(t.view(0).forcedCardId).toBeNull();
    t.expectSynced();
    t.draw(0); // red 7: playable, but not played for them
    expect(t.raw().players[0]!.hand).toHaveLength(hand.length + 2);
    expect(t.raw().discardPile.at(-1)!.number).toBe(5);
    expect(t.turn()).toBe(0);
    expect(t.view(0).forcedCardId).toBe(red7.id);
    expect(t.view(1).forcedCardId).toBeNull(); // only the drawer sees it
    expectRejected(() => t.draw(0), "must_play_drawn_card");
    t.expectSynced();
    t.play(0, red7.id);
    expect(t.turn()).toBe(1);
    t.expectSynced();
  });

  it("Draw N takes the whole penalty and ends the turn", () => {
    const t = make(3);
    const hand = spare();
    t.inject({ hands: [spare(), hand, spare()], turn: 1, stack: 10, stackMin: 10, top: wild("avalanche10"), color: "red" });
    t.draw(1);
    expect(t.raw().players[1]!.hand).toHaveLength(hand.length + 10);
    expect(t.raw().stack).toBe(0);
    expect(t.turn()).toBe(2);
    t.expectSynced();
  });

  it("Last card: catches are refused for 1.5 s, then the first catch costs exactly 2", () => {
    const t = make(3);
    const a = num("red", 1);
    t.inject({ hands: [[a, num("blue", 9)], spare(), spare()] });
    t.play(0, a.id);
    expect(t.view(1).pendingLastCards.map((p) => p.playerId)).toEqual([t.ids[0]]);
    t.advance(LAST_CARD_PROTECT_MS - 1);
    expectRejected(() => t.manager.play(t.code, t.ids[1]!, "catch", { targetId: t.ids[0] }), "catch_too_early");
    t.advance(1);
    // Two players press Catch at the same moment: the server applies them in order.
    t.manager.play(t.code, t.ids[1]!, "catch", { targetId: t.ids[0] });
    expectRejected(() => t.manager.play(t.code, t.ids[2]!, "catch", { targetId: t.ids[0] }), "catch_not_available");
    expect(t.raw().players[0]!.hand).toHaveLength(1 + LAST_CARD_PENALTY);
    expect(t.view(2).lastCatch).toMatchObject({ catcherId: t.ids[1], targetId: t.ids[0] });
    t.expectSynced();
  });

  it("Last card: declaring first removes the catch; an uncaught miss expires with no penalty", () => {
    const u = make(3);
    const b = num("red", 1);
    u.inject({ hands: [[b, num("blue", 9)], spare(), spare()] });
    u.play(0, b.id);
    u.advance(LAST_CARD_PROTECT_MS + 200); // even after protection, a declaration still saves them
    u.manager.play(u.code, u.ids[0]!, "lastCard", {});
    expectRejected(() => u.manager.play(u.code, u.ids[1]!, "catch", { targetId: u.ids[0] }), "catch_not_available");
    expect(u.raw().players[0]!.hand).toHaveLength(1);

    const v = make(3);
    const c = num("red", 1);
    v.inject({ hands: [[c, num("blue", 9)], spare(), spare()] });
    v.play(0, c.id);
    v.advance(LAST_CARD_PROTECT_MS + LAST_CARD_CATCH_MS);
    v.manager.tickRoom(v.code);
    expect(v.raw().pendingLastCards).toHaveLength(0);
    expect(v.raw().players[0]!.hand).toHaveLength(1);
    expectRejected(() => v.manager.play(v.code, v.ids[1]!, "catch", { targetId: v.ids[0] }), "catch_not_available");
    v.expectSynced();
  });

  it("Last card: an advance declaration with two cards takes effect on reaching one", () => {
    const t = make(3);
    const a = num("red", 1);
    t.inject({ hands: [[a, num("blue", 9)], spare(), spare()] });
    t.manager.play(t.code, t.ids[0]!, "lastCard", {});
    t.play(0, a.id);
    expect(t.raw().pendingLastCards).toHaveLength(0);
    t.advance(LAST_CARD_PROTECT_MS);
    expectRejected(() => t.manager.play(t.code, t.ids[1]!, "catch", { targetId: t.ids[0] }), "catch_not_available");
  });

  it("Overload: reaching 20 cards eliminates the player and turns skip them afterwards", () => {
    const t = make(4);
    const plus2 = colored("draw2", "red");
    t.inject({
      hands: [[plus2, num("red", 6), ...spare()], blues(18), [num("red", 1), ...spare()], [num("red", 2), ...spare()]],
    });
    t.play(0, plus2.id);
    t.draw(1); // takes 2 → 20 cards
    expect(t.raw().players[1]!.eliminated).toBe(true);
    expect(t.raw().players[1]!.hand).toHaveLength(0);
    expect(t.turn()).toBe(2);
    t.expectSynced();
    t.play(2, t.raw().players[2]!.hand[0]!.id);
    t.play(3, t.raw().players[3]!.hand[0]!.id);
    t.play(0, t.raw().players[0]!.hand[0]!.id); // red 6
    expect(t.turn()).toBe(2); // seat 1 is skipped
    t.expectSynced();
  });

  it("Round completion: emptying the hand wins at once and adds a session win", () => {
    const t = make(3);
    const last = num("red", 3);
    t.inject({ hands: [[last], spare(), spare()] });
    t.play(0, last.id);
    expect(t.raw().winnerId).toBe(t.ids[0]);
    const members = t.manager.viewFor(t.code, t.ids[1]!).members;
    expect(members.find((m) => m.id === t.ids[0])!.wins).toBe(1);
    t.expectSynced();
    expectRejected(() => t.play(1, t.raw().players[1]!.hand[0]!.id), "round_over");
  });
});

describe("live sockets stay in sync with the server", () => {
  it("Reverse updates every client's turn and direction", async () => {
    const store = new Store(":memory:");
    const manager = new RoomManager({ store, rng: createRng(3), disconnectGraceMs: 100 });
    const httpServer = createServer();
    const io = new Server(httpServer);
    attachSockets(io, manager);
    await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
    const sockets: ReturnType<typeof connect>[] = [];
    try {
      const clients: { socket: ReturnType<typeof connect>; states: RoomView[] }[] = [];
      for (let i = 0; i < 3; i++) {
        const socket = connect(url, { transports: ["websocket"], forceNew: true, reconnection: false });
        sockets.push(socket);
        const states: RoomView[] = [];
        socket.on("room:state", (v: RoomView) => states.push(v));
        await new Promise<void>((r) => socket.on("connect", () => r()));
        clients.push({ socket, states });
      }
      const created = await clients[0]!.socket.emitWithAck("room:create", { name: "A", avatar: {} });
      for (const c of clients.slice(1)) await c.socket.emitWithAck("room:join", { code: created.code, name: "B", avatar: {} });
      await clients[0]!.socket.emitWithAck("room:start", {});
      const code = created.code as string;
      const ids = manager.sessionOf(code)!.game!.players.map((p) => p.id);
      const byId = new Map(clients.map((c) => [c.states.at(-1)!.you, c]));

      const rev = colored("reverse", "red");
      const state = makeState({ hands: [[rev, ...spare()], spare(), [num("red", 4), ...spare()]] });
      state.players.forEach((p, i) => (p.id = ids[i]!));
      (manager.sessionOf(code) as { game: GameState }).game = state;

      const reply = await byId.get(ids[0]!)!.socket.emitWithAck("game:play", { cardId: rev.id });
      expect(reply).toMatchObject({ ok: true });
      // Each client gets its own broadcast; wait until all have arrived.
      await vi.waitFor(() => {
        for (const c of clients) {
          const g = c.states.at(-1)!.session.game!;
          expect(g.turnPlayerId).toBe(ids[2]);
          expect(g.direction).toBe(-1);
          expect(g.topCard.id).toBe(rev.id);
        }
      });
      const red4 = state.players[2]!.hand[0]!;
      expect((await byId.get(ids[2]!)!.socket.emitWithAck("game:play", { cardId: red4.id })).ok).toBe(true);
      await vi.waitFor(() => {
        for (const c of clients) expect(c.states.at(-1)!.session.game!.turnPlayerId).toBe(ids[1]);
      });
    } finally {
      for (const s of sockets) s.disconnect();
      manager.close();
      await new Promise<void>((r) => io.close(() => r()));
      store.close();
    }
  });
  it("simultaneous catches over sockets: exactly one succeeds, the target draws 2 once", async () => {
    const store = new Store(":memory:");
    const manager = new RoomManager({ store, rng: createRng(4), disconnectGraceMs: 100 });
    const httpServer = createServer();
    const io = new Server(httpServer);
    attachSockets(io, manager);
    await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
    const sockets: ReturnType<typeof connect>[] = [];
    try {
      const clients: { socket: ReturnType<typeof connect>; states: RoomView[] }[] = [];
      for (let i = 0; i < 3; i++) {
        const socket = connect(url, { transports: ["websocket"], forceNew: true, reconnection: false });
        sockets.push(socket);
        const states: RoomView[] = [];
        socket.on("room:state", (v: RoomView) => states.push(v));
        await new Promise<void>((r) => socket.on("connect", () => r()));
        clients.push({ socket, states });
      }
      const created = await clients[0]!.socket.emitWithAck("room:create", { name: "A", avatar: {} });
      for (const c of clients.slice(1)) await c.socket.emitWithAck("room:join", { code: created.code, name: "B", avatar: {} });
      await clients[0]!.socket.emitWithAck("room:start", {});
      const code = created.code as string;
      const ids = manager.sessionOf(code)!.game!.players.map((p) => p.id);
      const byId = new Map(clients.map((c) => [c.states.at(-1)!.you, c]));

      // p0 holds one undeclared card; still protected for another second.
      const state = makeState({ hands: [[num("blue", 9)], spare(), spare()], turn: 1 });
      state.players.forEach((p, i) => (p.id = ids[i]!));
      const t0 = Date.now();
      state.pendingLastCards = [{ playerId: ids[0]!, protectedUntil: t0 + 1000, expiresAt: t0 + 4000 }];
      (manager.sessionOf(code) as { game: GameState }).game = state;

      const early = await byId.get(ids[1]!)!.socket.emitWithAck("game:catch", { targetId: ids[0] });
      expect(early).toMatchObject({ ok: false, error: "catch_too_early" });

      state.pendingLastCards[0]!.protectedUntil = Date.now() - 1; // protection over
      const [a, b] = await Promise.all([
        byId.get(ids[1]!)!.socket.emitWithAck("game:catch", { targetId: ids[0] }),
        byId.get(ids[2]!)!.socket.emitWithAck("game:catch", { targetId: ids[0] }),
      ]);
      expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
      expect([a, b].find((r) => !r.ok)).toMatchObject({ error: "catch_not_available" });
      expect(manager.sessionOf(code)!.game!.players[0]!.hand).toHaveLength(3);
      await vi.waitFor(() => {
        for (const c of clients) {
          const g = c.states.at(-1)!.session.game!;
          expect(g.seats[0]!.cardCount).toBe(3);
          expect(g.pendingLastCards).toHaveLength(0);
          expect(g.lastCatch?.targetId).toBe(ids[0]);
        }
      });
    } finally {
      for (const s of sockets) s.disconnect();
      manager.close();
      await new Promise<void>((r) => io.close(() => r()));
      store.close();
    }
  });
});
