import { describe, expect, it } from "vitest";
import type { Difficulty } from "./bot.js";
import { type GameState, GameError, countCards, topCard } from "./engine.js";
import { createRng } from "./rng.js";
import { BOT_PROFILES } from "./bot.js";
import { MAX_PLAYERS } from "./rules.js";
import {
  AUTOPILOT_DELAY_MS,
  DEFAULT_TURN_TIMER,
  TURN_TIMER_CHOICES,
  type TurnTimerSeconds,
  normalizeTurnTimer,
  type Session,
  SessionError,
  act,
  addPlayer,
  autopilotDueAt,
  createSession,
  nextWakeAt,
  removePlayer,
  roundInProgress,
  sessionViewFor,
  setConnected,
  standings,
  startRound,
  tick,
  turnDeadline,
  updateSettings,
} from "./session.js";
import { blues, checkInvariants, colored, ctx, makeState, num, wild } from "./testing.js";

type Kind = "human" | Difficulty;

function seated(kinds: Kind[], game?: GameState, settings: Partial<Session["settings"]> = {}): Session {
  let s = createSession(settings);
  kinds.forEach((kind, i) => {
    s = addPlayer(s, {
      id: `p${i}`,
      name: `Player ${i}`,
      isBot: kind !== "human",
      ...(kind === "human" ? {} : { difficulty: kind }),
    });
  });
  return game ? { ...s, game, round: 1, turnStartedAt: 0, lastActionAt: 0 } : s;
}

function expectSessionError(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(SessionError);
    expect((err as SessionError).code).toBe(code);
    return;
  }
  throw new Error(`Expected SessionError ${code}`);
}

const endRound = (s: Session): Session => ({ ...s, game: { ...s.game!, winnerId: s.game!.players[0]!.id } });

describe("lobby", () => {
  it("seats players in join order", () => {
    const s = seated(["human", "easy", "hard"]);
    expect(s.seats.map((x) => [x.id, x.isBot, x.difficulty, x.connected, x.wins])).toEqual([
      ["p0", false, null, true, 0],
      ["p1", true, "easy", true, 0],
      ["p2", true, "hard", true, 0],
    ]);
  });

  it("gives new bots the room's difficulty by default", () => {
    const s = addPlayer(createSession({ botDifficulty: "hard" }), { id: "b", name: "Bot 1", isBot: true });
    expect(s.seats[0]!.difficulty).toBe("hard");
  });

  it("rejects duplicates and an 11th player", () => {
    const full = seated(Array.from({ length: MAX_PLAYERS }, () => "easy" as const));
    expectSessionError(() => addPlayer(full, { id: "extra", name: "Extra" }), "room_full");
    expectSessionError(() => addPlayer(full, { id: "p0", name: "Again" }), "duplicate_player");
  });

  it("counts late arrivals toward the 10-player limit", () => {
    let s = startRound(seated(Array.from({ length: 9 }, () => "easy" as const)), ctx());
    s = addPlayer(s, { id: "late", name: "Late" });
    expect(s.waiting.map((x) => x.id)).toEqual(["late"]);
    expectSessionError(() => addPlayer(s, { id: "later", name: "Later" }), "room_full");
  });

  it("validates host settings and applies difficulty to seated bots", () => {
    const s = seated(["human", "easy"]);
    for (const t of [0, 7, 10, 15] as const) expect(updateSettings(s, { turnTimer: t }).settings.turnTimer).toBe(t);
    // The old 30 and 60 second timers are no longer offered.
    for (const t of [20, 30, 60]) expectSessionError(() => updateSettings(s, { turnTimer: t as never }), "invalid_setting");
    expectSessionError(() => updateSettings(s, { botDifficulty: "expert" as never }), "invalid_setting");
    const hard = updateSettings(s, { botDifficulty: "hard" });
    expect(hard.seats[1]!.difficulty).toBe("hard");
    expect(hard.seats[0]!.difficulty).toBeNull();
  });

  it("removes a player between rounds but keeps their seat during one", () => {
    const lobby = seated(["human", "human", "easy"]);
    expect(removePlayer(lobby, "p1", 0).seats.map((x) => x.id)).toEqual(["p0", "p2"]);

    const playing = startRound(lobby, ctx());
    const left = removePlayer(playing, "p1", 500);
    expect(left.seats.map((x) => x.id)).toEqual(["p0", "p1", "p2"]);
    expect(left.seats[1]!.connected).toBe(false);
    expectSessionError(() => removePlayer(playing, "ghost", 0), "unknown_player");
  });
});

describe("rounds", () => {
  it("needs at least two players", () => {
    expectSessionError(() => startRound(seated(["human"]), ctx()), "not_enough_players");
  });

  it("deals a round with every seat in order", () => {
    const s = startRound(seated(["human", "easy", "hard"]), ctx(1000));
    expect(s.round).toBe(1);
    expect(s.game!.players.map((p) => p.id)).toEqual(["p0", "p1", "p2"]);
    expect(s.turnStartedAt).toBe(1000);
    expect(roundInProgress(s)).toBe(true);
    expectSessionError(() => startRound(s, ctx()), "round_in_progress");
  });

  it("seats late arrivals at the next round", () => {
    let s = startRound(seated(["human", "easy"]), ctx());
    s = addPlayer(s, { id: "late", name: "Late" });
    expect(s.game!.players).toHaveLength(2);
    s = startRound(endRound(s), ctx());
    expect(s.seats.map((x) => x.id)).toEqual(["p0", "p1", "late"]);
    expect(s.waiting).toHaveLength(0);
    expect(s.game!.players.map((p) => p.id)).toEqual(["p0", "p1", "late"]);
  });

  it("rotates the starting seat each round", () => {
    let s = startRound(seated(["human", "human", "human"]), ctx());
    expect(s.game!.turn).toBe(0);
    s = startRound(endRound(s), ctx());
    expect(s.game!.turn).toBe(1);
    s = startRound(endRound(s), ctx());
    expect(s.game!.turn).toBe(2);
  });

  it("uses two decks once 7 or more are seated", () => {
    const s = startRound(seated(Array.from({ length: 7 }, () => "easy" as const)), ctx());
    expect(s.game!.deckSize).toBe(258);
    expect(countCards(s.game!)).toBe(258);
  });

  it("rejects actions when no round has started", () => {
    expectSessionError(() => act(seated(["human", "human"]), { type: "draw", playerId: "p0" }, ctx()), "no_round");
  });
});

describe("session wins", () => {
  it("credits the round winner once", () => {
    const last = num("red", 1);
    const s0 = seated(["human", "human"], makeState({ hands: [[last], blues(3)] }));
    const s1 = act(s0, { type: "play", playerId: "p0", cardId: last.id }, ctx());
    expect(s1.seats[0]!.wins).toBe(1);
    expect(s1.lastWinnerId).toBe("p0");
    expect(roundInProgress(s1)).toBe(false);
    expect(() => act(s1, { type: "draw", playerId: "p1" }, ctx())).toThrow(GameError);
    expect(act(s1, { type: "tick" }, ctx(99_999)).seats[0]!.wins).toBe(1);
  });

  it("credits a win by elimination", () => {
    const s0 = seated(
      ["human", "human"],
      makeState({ hands: [blues(15), blues(3)], top: wild("surge6"), color: "red", stack: 6, stackMin: 6 }),
    );
    const s1 = act(s0, { type: "draw", playerId: "p0" }, ctx());
    expect(s1.lastWinnerId).toBe("p1");
    expect(s1.seats[1]!.wins).toBe(1);
  });

  it("ranks standings by wins, keeping seat order on ties", () => {
    const s = seated(["human", "human", "human", "human"]);
    const scored = { ...s, seats: s.seats.map((x, i) => ({ ...x, wins: [1, 2, 1, 0][i]! })) };
    expect(standings(scored).map((x) => x.id)).toEqual(["p1", "p0", "p2", "p3"]);
  });
});

describe("turn timer", () => {
  const humanTurn = (timer: TurnTimerSeconds) =>
    seated(["human", "human"], makeState({ hands: [[num("red", 1), ...blues(3)], blues(3)] }), {
      turnTimer: timer,
    });

  it("restarts when the turn changes", () => {
    const s = humanTurn(15);
    const card = s.game!.players[0]!.hand[0]!;
    const next = act(s, { type: "play", playerId: "p0", cardId: card.id }, ctx(5000));
    expect(next.turnStartedAt).toBe(5000);
    expect(turnDeadline(next)).toBe(20_000);
  });

  it("keeps running while a drawn wild waits for its color", () => {
    const s = seated(["human", "human"], makeState({ hands: [blues(3), blues(3)], draw: [num("blue", 1), wild()] }), {
      turnTimer: 15,
    });
    const first = act(s, { type: "draw", playerId: "p0" }, ctx(6000)); // blue 1: no match, keeps the turn
    expect(first.game!.forcedCardId).toBeNull();
    expect(first.game!.turn).toBe(0);
    const forced = act(first, { type: "draw", playerId: "p0" }, ctx(7000)); // the wild
    expect(forced.game!.forcedCardId).not.toBeNull();
    expect(forced.turnStartedAt).toBe(0);
    expect(forced.lastActionAt).toBe(7000);

    const resolved = tick(forced, ctx(15_000));
    expect(resolved.game!.forcedCardId).toBeNull();
    expect(resolved.game!.turn).toBe(1);
  });

  it("hands the turn to a bot when it expires", () => {
    const s = humanTurn(15);
    expect(turnDeadline(s)).toBe(15_000);
    expect(tick(s, ctx(14_999)).game!.turnSeq).toBe(0);
    const after = tick(s, ctx(15_000));
    expect(after.game!.turnSeq).toBe(1);
    expect(topCard(after.game!).number).toBe(1);
    expect(after.turnStartedAt).toBe(15_000);
  });

  it("offers Off, 7, 10 and 15 seconds, with 10 as the default", () => {
    expect(TURN_TIMER_CHOICES).toEqual([0, 7, 10, 15]);
    expect(DEFAULT_TURN_TIMER).toBe(10);
  });

  it("maps timers saved by older versions to the closest choice, never failing", () => {
    expect(normalizeTurnTimer(30)).toBe(15);
    expect(normalizeTurnTimer(60)).toBe(15);
    expect(normalizeTurnTimer(5)).toBe(7);
    expect(normalizeTurnTimer(0)).toBe(0);
    expect(normalizeTurnTimer(-4)).toBe(0);
    for (const t of TURN_TIMER_CHOICES) expect(normalizeTurnTimer(t)).toBe(t);
    for (const bad of [undefined, null, "30", Number.NaN, Number.POSITIVE_INFINITY, {}]) {
      expect(normalizeTurnTimer(bad)).toBe(DEFAULT_TURN_TIMER);
    }
  });

  for (const timer of [7, 10, 15] as const) {
    it(`${timer} s: counts down from the turn start and hands an expired turn to a bot`, () => {
      const s = humanTurn(timer);
      expect(turnDeadline(s)).toBe(timer * 1000);
      expect(sessionViewFor(s, "p0").turnDeadline).toBe(timer * 1000);
      expect(tick(s, ctx(timer * 1000 - 1)).game!.turnSeq).toBe(0);
      const after = tick(s, ctx(timer * 1000));
      expect(after.game!.turnSeq).toBe(1);
      expect(turnDeadline(after)).toBe(2 * timer * 1000);
    });
  }

  it("drawing one card per press never restarts or extends the timer", () => {
    const s = seated(
      ["human", "human"],
      makeState({ hands: [blues(3), blues(3)], draw: [num("blue", 1), num("blue", 2), num("blue", 4)] }),
      { turnTimer: 10 },
    );
    let t = s;
    for (const [i, at] of [2000, 4000, 6000].entries()) {
      t = act(t, { type: "draw", playerId: "p0" }, ctx(at)); // no match: one card, same turn
      expect(t.game!.players[0]!.hand).toHaveLength(4 + i);
      expect(t.game!.turn).toBe(0);
      expect(turnDeadline(t)).toBe(10_000);
    }
    // Past the deadline the autopilot finishes the turn (its moves are paced like a bot's).
    expect(tick(t, ctx(9_999))).toEqual(t);
    let at = 10_000;
    while (t.game!.turn === 0 && at < 60_000) {
      t = tick(t, ctx(at));
      at += AUTOPILOT_DELAY_MS;
    }
    expect(t.game!.turn).toBe(1);
  });

  it("never expires when the timer is off", () => {
    const s = humanTurn(0);
    expect(turnDeadline(s)).toBeNull();
    expect(autopilotDueAt(s)).toBeNull();
    expect(tick(s, ctx(10 ** 9))).toEqual(s);
  });

  it("covers the human with the room's bot difficulty", () => {
    const skip = colored("skip", "red");
    const s = seated(
      ["human", "human", "human"],
      makeState({ hands: [[num("red", 3), num("red", 4), skip], blues(2), blues(5)] }),
      { turnTimer: 15, botDifficulty: "hard" },
    );
    expect(topCard(tick(s, ctx(15_000)).game!).id).toBe(skip.id);
  });
});

describe("autopilot for bots and disconnected players", () => {
  it("bots move after a short pause", () => {
    const s = seated(["easy", "human"], makeState({ hands: [[num("red", 1), ...blues(3)], blues(3)] }));
    expect(autopilotDueAt(s)).toBe(AUTOPILOT_DELAY_MS);
    expect(tick(s, ctx(AUTOPILOT_DELAY_MS - 1)).game!.turnSeq).toBe(0);
    expect(tick(s, ctx(AUTOPILOT_DELAY_MS)).game!.turnSeq).toBe(1);
  });

  it("takes over a disconnected player's turn, timed from the disconnect", () => {
    const s = seated(["human", "human"], makeState({ hands: [[num("red", 1), ...blues(3)], blues(3)] }));
    const away = setConnected(s, "p0", false, 4000);
    expect(autopilotDueAt(away)).toBe(4000 + AUTOPILOT_DELAY_MS);
    expect(tick(away, ctx(4000 + AUTOPILOT_DELAY_MS)).game!.turnSeq).toBe(1);
  });

  it("stops once the player reconnects", () => {
    const s = seated(["human", "human"], makeState({ hands: [[num("red", 1), ...blues(3)], blues(3)] }));
    const back = setConnected(setConnected(s, "p0", false, 0), "p0", true, 100);
    expect(back.seats[0]!.connected).toBe(true);
    expect(autopilotDueAt(back)).toBeNull();
  });

  it("a human's missed declaration is never penalized unless someone catches it", () => {
    const red7 = num("red", 7);
    const human = seated(["human", "human"], makeState({ hands: [[red7, num("blue", 1)], blues(3)] }));
    const after = act(human, { type: "play", playerId: "p0", cardId: red7.id }, ctx(1000));
    expect(after.game!.pendingLastCards).toEqual([{ playerId: "p0", since: 1000 }]);
    expect(nextWakeAt(after)).toBeNull(); // nothing is scheduled: no timer, no automatic penalty
    const later = tick(after, ctx(10 * 60_000));
    expect(later.game!.players[0]!.hand).toHaveLength(1);
    const caught = act(later, { type: "catchLastCard", playerId: "p1", targetId: "p0" }, ctx(10 * 60_000));
    expect(caught.game!.players[0]!.hand).toHaveLength(3);
  });

  it("a hard bot catches an undeclared human, but only after a human-like delay", () => {
    const red7 = num("red", 7);
    // rng 0: the bot always decides to catch, at the earliest moment its profile allows.
    const s = seated(["human", "hard"], makeState({ hands: [[red7, num("blue", 1)], blues(3)] }));
    const after = act(s, { type: "play", playerId: "p0", cardId: red7.id }, { rng: () => 0, now: 1000 });
    const reaction = after.reactions!.find((r) => r.kind === "catch")!;
    expect(reaction.at).toBe(1000 + BOT_PROFILES.hard.catchDelay[0]);
    expect(BOT_PROFILES.hard.catchDelay[0]).toBeGreaterThanOrEqual(1000);
    expect(nextWakeAt(after)).toBeLessThanOrEqual(reaction.at);
    const before = tick(after, ctx(reaction.at - 1));
    expect(before.game!.players[0]!.hand).toHaveLength(1);
    const caught = tick(after, ctx(reaction.at));
    expect(caught.game!.players[0]!.hand).toHaveLength(3);
    expect(caught.game!.lastCatch).toMatchObject({ catcherId: "p1", targetId: "p0" });
  });

  it("a human who declares before the bot reacts is safe", () => {
    const red7 = num("red", 7);
    const s = seated(["human", "hard"], makeState({ hands: [[red7, num("blue", 1)], blues(3)] }));
    const after = act(s, { type: "play", playerId: "p0", cardId: red7.id }, { rng: () => 0, now: 1000 });
    const declared = act(after, { type: "callLastCard", playerId: "p0" }, ctx(1200));
    expect(declared.reactions).toEqual([]);
    const later = tick(declared, ctx(10_000));
    expect(later.game!.players[0]!.hand).toHaveLength(1);
  });

  it("a bot that reaches one card declares on its own schedule", () => {
    const bot = seated(["hard", "human"], makeState({ hands: [[num("blue", 1)], blues(3)], draw: [num("red", 2)] }));
    const drew = tick(bot, { rng: () => 0, now: AUTOPILOT_DELAY_MS }); // draws the red 2, one card only
    expect(drew.game!.players[0]!.hand).toHaveLength(2);
    expect(drew.game!.turn).toBe(0);
    const at = AUTOPILOT_DELAY_MS + drew.nextMoveDelayMs!;
    const played = tick(drew, { rng: () => 0, now: at }); // then plays it, declaring in advance (rng 0)
    expect(played.game!.players[0]!.hand).toHaveLength(1);
    expect(played.game!.pendingLastCards).toHaveLength(0);
  });

  it("a bot that forgot declares later, and loses the race to a human catch if too slow", () => {
    const red7 = num("red", 7);
    const s = seated(["easy", "human"], makeState({ hands: [[red7, num("blue", 1)], blues(3)] }));
    // Did not declare with the play; rng 0.5 makes the easy bot plan a slow declaration.
    const after = act(s, { type: "play", playerId: "p0", cardId: red7.id, declareLastCard: false }, { rng: () => 0.5, now: 1000 });
    const decl = after.reactions!.find((r) => r.kind === "declare")!;
    expect(decl.at).toBeGreaterThan(1500);
    // The human catches before the bot's declaration time.
    const caught = act(after, { type: "catchLastCard", playerId: "p1", targetId: "p0" }, ctx(1500));
    expect(caught.game!.players[0]!.hand).toHaveLength(3);
    const latePress = tick(caught, ctx(decl.at)); // the bot's declaration now finds nothing to do
    expect(latePress.game!.players[0]!.hand).toHaveLength(3);
  });

  it("wakes for whichever comes first", () => {
    const red7 = num("red", 7);
    const s = seated(["human", "easy"], makeState({ hands: [[red7, num("blue", 1)], blues(3)] }));
    const next = act(s, { type: "play", playerId: "p0", cardId: red7.id }, ctx(1000));
    // The easy bot thinks for a random, human-like time before moving.
    const think = next.nextMoveDelayMs!;
    expect(think).toBeGreaterThanOrEqual(BOT_PROFILES.easy.turnDelay[0]);
    expect(think).toBeLessThanOrEqual(BOT_PROFILES.easy.turnDelay[1]);
    const candidates = [1000 + think, ...next.reactions!.map((r) => r.at)];
    expect(nextWakeAt(next)).toBe(Math.min(...candidates));
    expect(nextWakeAt(endRound(next))).toBeNull();
  });
});

describe("privacy", () => {
  it("a player's session view holds no other hand or draw pile card", () => {
    const s = startRound(seated(["human", "easy", "hard"]), ctx(0, 9));
    const text = JSON.stringify(sessionViewFor(s, "p0"));
    for (const c of [...s.game!.players[1]!.hand, ...s.game!.players[2]!.hand, ...s.game!.drawPile]) {
      expect(text).not.toContain(`"${c.id}"`);
    }
    expect(sessionViewFor(s, "p0").game!.hand).toHaveLength(7);
  });

  it("a late arrival sees the table but no hand", () => {
    let s = startRound(seated(["human", "easy"]), ctx(0, 2));
    s = addPlayer(s, { id: "late", name: "Late" });
    const view = sessionViewFor(s, "late");
    expect(view.game!.hand).toHaveLength(0);
    expect(view.game!.seats).toHaveLength(2);
    expect(view.waiting.map((x) => x.id)).toEqual(["late"]);
    const text = JSON.stringify(view);
    for (const p of s.game!.players) for (const c of p.hand) expect(text).not.toContain(`"${c.id}"`);
  });
});

describe("whole sessions", () => {
  function play(kinds: Kind[], rounds: number, seed: number, disconnect: string[] = []) {
    const rng = createRng(seed);
    let now = 0;
    let s = seated(kinds, undefined, { turnTimer: 15 });
    for (const id of disconnect) s = setConnected(s, id, false, now);
    const ids = s.seats.map((x) => x.id);
    for (let r = 0; r < rounds; r++) {
      s = startRound(s, { rng, now });
      let guard = 0;
      while (roundInProgress(s)) {
        if (guard++ > 50_000) throw new Error("round did not finish");
        now = Math.max(now, nextWakeAt(s)!);
        s = tick(s, { rng, now });
        checkInvariants(s.game!);
        expect(s.seats.map((x) => x.id)).toEqual(ids);
      }
    }
    return s;
  }

  it("two bots play three rounds and every win is counted", () => {
    const s = play(["easy", "hard"], 3, 1);
    expect(s.round).toBe(3);
    expect(s.seats.reduce((n, x) => n + x.wins, 0)).toBe(3);
  });

  it("ten seats of bots and absent humans finish several rounds", () => {
    const kinds: Kind[] = ["human", "easy", "hard", "human", "easy", "hard", "easy", "hard", "human", "easy"];
    const s = play(kinds, 3, 7, ["p0", "p3", "p8"]);
    expect(s.seats.reduce((n, x) => n + x.wins, 0)).toBe(3);
    expect(s.game!.deckSize).toBe(258);
  });

  it("humans on an expired timer are covered until the round ends", () => {
    const s = play(["human", "human", "human"], 2, 3);
    expect(s.seats.reduce((n, x) => n + x.wins, 0)).toBe(2);
  });

  it("survives a save and restore in the middle of a round", () => {
    const rngA = createRng(5);
    let s = startRound(seated(["easy", "hard", "easy", "hard"]), { rng: rngA, now: 0 });
    for (let i = 0; i < 30 && roundInProgress(s); i++) s = tick(s, { rng: rngA, now: nextWakeAt(s)! });
    const saved = JSON.stringify(s);

    const run = (start: Session) => {
      const rng = createRng(6);
      let x = start;
      for (let i = 0; i < 40 && roundInProgress(x); i++) x = tick(x, { rng, now: nextWakeAt(x)! });
      return x;
    };
    expect(run(JSON.parse(saved) as Session)).toEqual(run(s));
  });
});
