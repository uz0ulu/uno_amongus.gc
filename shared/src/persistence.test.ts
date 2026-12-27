/**
 * Engine-level guarantees the server relies on to survive reconnections and
 * restarts: the state is plain JSON, seats never move, and the autopilot can
 * finish any player's turn from that player's view alone. Socket and SQLite
 * reconnection tests live with the server.
 */
import { describe, expect, it } from "vitest";
import { chooseBotAction } from "./bot.js";
import { type GameState, applyAction, createGame } from "./engine.js";
import { createRng } from "./rng.js";
import { blues, botStep, checkInvariants, makeState, num, wild } from "./testing.js";
import { viewFor } from "./view.js";

const roundTrip = (s: GameState): GameState => JSON.parse(JSON.stringify(s)) as GameState;

function advance(state: GameState, steps: number, seed: number, startAt = 0): GameState {
  const rng = createRng(seed);
  let s = state;
  for (let i = 1; i <= steps && s.winnerId === null; i++) s = botStep(s, rng, (startAt + i) * 1000);
  return s;
}

describe("restoring a saved round", () => {
  it("continues exactly as if the server had never restarted", () => {
    const start = advance(createGame({ playerIds: ["a", "b", "c", "d"], rng: createRng(11) }), 25, 1);
    const saved = JSON.stringify(start);

    const uninterrupted = advance(start, 40, 2, 25);
    const restored = advance(JSON.parse(saved) as GameState, 40, 2, 25);
    expect(restored).toEqual(uninterrupted);
  });

  it("keeps the in-progress turn: stack, forced card and Last card timers", () => {
    const w = wild();
    const s = makeState({ hands: [[w, ...blues(3)], [num("red", 1)], blues(3)], stack: 0 });
    s.forcedCardId = w.id;
    s.pendingLastCards = [{ playerId: "p1", protectedUntil: 12_345, expiresAt: 15_345 }];
    s.lastCatch = { catcherId: "p0", targetId: "p2", at: 9_000 };
    s.stack = 0;
    const back = roundTrip(s);
    expect(back).toEqual(s);
    expect(viewFor(back, "p0")).toEqual(viewFor(s, "p0"));
    expect(viewFor(back, "p1")).toEqual(viewFor(s, "p1"));
  });

  it("gives a reconnecting player the same hand and seat", () => {
    const s = advance(createGame({ playerIds: ["a", "b", "c"], rng: createRng(3) }), 10, 4);
    const back = roundTrip(s);
    for (const id of ["a", "b", "c"]) expect(viewFor(back, id)).toEqual(viewFor(s, id));
  });
});

describe("seats", () => {
  it("never move, even after eliminations", () => {
    const ids = Array.from({ length: 10 }, (_, i) => `p${i}`);
    for (let seed = 1; seed <= 6; seed++) {
      const rng = createRng(seed);
      let s = createGame({ playerIds: ids, rng });
      while (s.winnerId === null) {
        s = botStep(s, rng, s.turnSeq * 1000);
        expect(s.players.map((p) => p.id)).toEqual(ids);
      }
    }
  });
});

describe("autopilot for a timed-out or disconnected player", () => {
  it("plays a legal move using only that player's view", () => {
    for (let seed = 0; seed < 50; seed++) {
      const s = advance(createGame({ playerIds: ["host", "away", "bot"], rng: createRng(seed) }), seed % 7, seed);
      if (s.winnerId !== null) continue;
      const absent = s.players[s.turn]!.id;
      const action = chooseBotAction(viewFor(s, absent), "easy", createRng(seed));
      if (!action) throw new Error("autopilot returned no move");
      const next = applyAction(s, action, { rng: createRng(seed), now: 0 });
      checkInvariants(next);
      // The turn moved on, the round ended, or the absent player drew exactly one card
      // and keeps the turn (to play it if it matches, or to draw again).
      const drewOne =
        next.turn === s.turn && next.players[s.turn]!.hand.length === s.players[s.turn]!.hand.length + 1;
      expect(next.turnSeq > s.turnSeq || next.winnerId !== null || drewOne).toBe(true);
    }
  });

  it("finishes a turn left waiting on a drawn wild", () => {
    const w = wild();
    const s = makeState({ hands: [[w, ...blues(3)], blues(3)] });
    s.forcedCardId = w.id;
    const action = chooseBotAction(viewFor(s, "p0"), "easy", createRng(1));
    const next = applyAction(s, action!, { rng: createRng(1), now: 0 });
    expect(next.forcedCardId).toBeNull();
    expect(next.turn).toBe(1);
  });

  it("can play a whole round for every seat", () => {
    let s = createGame({ playerIds: ["x", "y"], rng: createRng(21) });
    const rng = createRng(22);
    let guard = 0;
    while (s.winnerId === null && guard++ < 20_000) {
      const id = s.players[s.turn]!.id;
      s = applyAction(s, chooseBotAction(viewFor(s, id), "hard", rng)!, { rng, now: guard * 1000 });
      s = applyAction(s, { type: "tick" }, { rng, now: guard * 1000 + 10_000 });
      checkInvariants(s);
    }
    expect(s.winnerId).not.toBeNull();
  });
});
