import { describe, expect, it } from "vitest";
import { createGame } from "./engine.js";
import { createRng } from "./rng.js";
import { blues, makeState, num, wild } from "./testing.js";
import { nextSeatInView, viewFor } from "./view.js";

describe("viewFor", () => {
  it("shows your hand and only card counts for everyone else", () => {
    const s = createGame({ playerIds: ["a", "b", "c"], rng: createRng(8) });
    const v = viewFor(s, "b");
    expect(v.you).toBe("b");
    expect(v.hand.map((c) => c.id)).toEqual(s.players[1]!.hand.map((c) => c.id));
    expect(v.seats).toEqual([
      { id: "a", cardCount: 7, eliminated: false },
      { id: "b", cardCount: 7, eliminated: false },
      { id: "c", cardCount: 7, eliminated: false },
    ]);
    expect(v.drawPileCount).toBe(s.drawPile.length);
    expect(v.turnPlayerId).toBe("a");
    expect(v.topCard).toEqual(s.discardPile[0]);
    expect(Object.keys(v)).not.toContain("drawPile");
    expect(Object.keys(v)).not.toContain("players");
  });

  it("shows a forced drawn card only to its owner", () => {
    const w = wild();
    const s = makeState({ hands: [[w, ...blues(2)], blues(3)] });
    s.forcedCardId = w.id;
    expect(viewFor(s, "p0").forcedCardId).toBe(w.id);
    expect(viewFor(s, "p1").forcedCardId).toBeNull();
  });

  it("returns copies, so a client cannot change the game state", () => {
    const s = makeState({ hands: [[num("red", 1), ...blues(2)], blues(3)] });
    const v = viewFor(s, "p0");
    v.hand[0]!.number = 9;
    v.topCard.number = 9;
    expect(s.players[0]!.hand[0]!.number).toBe(1);
    expect(s.discardPile[0]!.number).toBe(5);
  });

  it("rejects unknown players", () => {
    expect(() => viewFor(makeState({ hands: [blues(1), blues(1)] }), "nobody")).toThrow();
  });
});

describe("nextSeatInView", () => {
  it("follows the direction of play and skips eliminated seats", () => {
    const s = makeState({ hands: [blues(1), [], blues(1), blues(1)], eliminated: [1] });
    expect(nextSeatInView(viewFor(s, "p0"), "p0").id).toBe("p2");
    expect(nextSeatInView(viewFor({ ...s, direction: -1 }, "p0"), "p0").id).toBe("p3");
  });
});
