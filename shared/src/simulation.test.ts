/**
 * Whole rounds played bot-vs-bot (even seats Easy, odd seats Hard). Every step
 * checks that no card is lost or duplicated, nobody keeps 20+ cards, and the
 * turn never lands on an eliminated seat.
 */
import { describe, expect, it } from "vitest";
import { simulate } from "./testing.js";

function runMany(playerCount: number, seeds: number) {
  const results = [];
  for (let seed = 1; seed <= seeds; seed++) results.push(simulate(playerCount, seed));
  return results;
}

describe("full rounds", () => {
  it("two-player rounds always finish with a winner", () => {
    const results = runMany(2, 40);
    for (const { state } of results) {
      expect(state.winnerId).toMatch(/^p[01]$/);
      expect(state.deckSize).toBe(129);
    }
  });

  it("ten-player rounds use two decks and always finish", () => {
    const results = runMany(10, 12);
    for (const { state } of results) {
      expect(state.deckSize).toBe(258);
      expect(state.players).toHaveLength(10);
      expect(state.winnerId).not.toBeNull();
      const winner = state.players.find((p) => p.id === state.winnerId)!;
      expect(winner.eliminated).toBe(false);
    }
  });

  it("every table size from 3 to 9 finishes", () => {
    for (let n = 3; n <= 9; n++) {
      for (const { state } of runMany(n, 4)) {
        expect(state.winnerId).not.toBeNull();
        expect(state.deckSize).toBe(n >= 7 ? 258 : 129);
      }
    }
  });

  it("the winner either emptied their hand or outlasted everyone", () => {
    for (const { state } of [...runMany(2, 10), ...runMany(5, 10), ...runMany(10, 4)]) {
      const winner = state.players.find((p) => p.id === state.winnerId)!;
      const othersOut = state.players.every((p) => p === winner || p.eliminated);
      expect(winner.hand.length === 0 || othersOut).toBe(true);
    }
  });
});
