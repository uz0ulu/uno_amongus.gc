import { describe, expect, it } from "vitest";
import { DECK_SIZE, buildDeck, deckCopiesFor, drawValue } from "./cards.js";
import {
  type Action,
  type GameState,
  GameError,
  applyAction,
  countCards,
  createGame,
  tableOf,
  topCard,
} from "./engine.js";
import { createRng } from "./rng.js";
import { OVERLOAD_THRESHOLD, canPlayCard } from "./rules.js";
import { blues, checkInvariants, colored, ctx, makeState, num, wild } from "./testing.js";

type PlayExtras = Omit<Extract<Action, { type: "play" }>, "type" | "playerId" | "cardId">;

const play = (s: GameState, playerId: string, cardId: string, extras: PlayExtras = {}, now = 0) =>
  applyAction(s, { type: "play", playerId, cardId, ...extras }, ctx(now));
const draw = (s: GameState, playerId: string, now = 0) => applyAction(s, { type: "draw", playerId }, ctx(now));
const callLast = (s: GameState, playerId: string) => applyAction(s, { type: "callLastCard", playerId }, ctx());
const tick = (s: GameState, now: number) => applyAction(s, { type: "tick" }, ctx(now));
const catchLast = (s: GameState, playerId: string, targetId: string, now: number) =>
  applyAction(s, { type: "catchLastCard", playerId, targetId }, ctx(now));
const window = (at: number) => ({ since: at });
const hand = (s: GameState, i: number) => s.players[i]!.hand;

function expectError(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(GameError);
    expect((err as GameError).code).toBe(code);
    return;
  }
  throw new Error(`Expected GameError ${code}`);
}

/** Spare cards that don't match a red 5, so nobody wins by accident. */
const spare = () => blues(3);

// ---------------------------------------------------------------------------

describe("deck", () => {
  it("has 129 cards in the approved composition", () => {
    const deck = buildDeck();
    expect(deck).toHaveLength(DECK_SIZE);
    const count = (pred: (c: (typeof deck)[number]) => boolean) => deck.filter(pred).length;

    expect(count((c) => c.kind === "number")).toBe(76);
    expect(count((c) => c.kind === "number" && c.number === 0)).toBe(4);
    expect(count((c) => c.kind === "number" && c.number === 7)).toBe(8);
    expect(count((c) => c.kind === "skip")).toBe(8);
    expect(count((c) => c.kind === "reverse")).toBe(8);
    expect(count((c) => c.kind === "draw2")).toBe(8);
    expect(count((c) => c.kind === "draw4")).toBe(4);
    expect(count((c) => c.kind === "shield")).toBe(4);
    expect(count((c) => c.kind === "sweep")).toBe(4);
    expect(count((c) => c.kind === "wild")).toBe(4);
    expect(count((c) => c.kind === "recoil4")).toBe(4);
    expect(count((c) => c.kind === "surge6")).toBe(3);
    expect(count((c) => c.kind === "avalanche10")).toBe(2);
    expect(count((c) => c.kind === "relay")).toBe(4);
    expect(count((c) => c.color === null)).toBe(17);
    for (const color of ["red", "blue", "green", "yellow"] as const) {
      expect(count((c) => c.color === color)).toBe(28);
    }
  });

  it("combines two decks with unique ids", () => {
    const deck = buildDeck(2);
    expect(deck).toHaveLength(258);
    expect(new Set(deck.map((c) => c.id)).size).toBe(258);
  });

  it("uses one deck for 2–6 players and two for 7–10", () => {
    for (let n = 2; n <= 6; n++) expect(deckCopiesFor(n)).toBe(1);
    for (let n = 7; n <= 10; n++) expect(deckCopiesFor(n)).toBe(2);
  });

  it("knows each card's draw value", () => {
    expect(drawValue({ kind: "draw2" })).toBe(2);
    expect(drawValue({ kind: "draw4" })).toBe(4);
    expect(drawValue({ kind: "recoil4" })).toBe(4);
    expect(drawValue({ kind: "surge6" })).toBe(6);
    expect(drawValue({ kind: "avalanche10" })).toBe(10);
    expect(drawValue({ kind: "number" })).toBe(0);
    expect(drawValue({ kind: "shield" })).toBe(0);
    expect(drawValue({ kind: "relay" })).toBe(0);
  });
});

describe("createGame", () => {
  it("deals 7 cards each and starts on a number card", () => {
    const s = createGame({ playerIds: ["a", "b", "c", "d"], rng: createRng(1) });
    for (const p of s.players) expect(p.hand).toHaveLength(7);
    expect(s.discardPile).toHaveLength(1);
    expect(topCard(s).kind).toBe("number");
    expect(s.currentColor).toBe(topCard(s).color);
    expect(s.deckSize).toBe(129);
    expect(countCards(s)).toBe(129);
    expect(s.turn).toBe(0);
    expect(s.direction).toBe(1);
    expect(s.stack).toBe(0);
    checkInvariants(s);
  });

  it("starts on a number card for many shuffles", () => {
    for (let seed = 0; seed < 200; seed++) {
      const s = createGame({ playerIds: ["a", "b"], rng: createRng(seed) });
      expect(topCard(s).kind).toBe("number");
      checkInvariants(s);
    }
  });

  it("uses two decks for 7 and 10 players", () => {
    const seven = createGame({ playerIds: ["1", "2", "3", "4", "5", "6", "7"], rng: createRng(2) });
    expect(seven.deckSize).toBe(258);
    const ten = createGame({ playerIds: Array.from({ length: 10 }, (_, i) => `p${i}`), rng: createRng(3) });
    expect(ten.deckSize).toBe(258);
    expect(ten.drawPile).toHaveLength(258 - 70 - 1);
    checkInvariants(ten);
  });

  it("honours the starting seat", () => {
    expect(createGame({ playerIds: ["a", "b", "c", "d"], rng: createRng(1), startIndex: 3 }).turn).toBe(3);
    expect(createGame({ playerIds: ["a", "b", "c", "d"], rng: createRng(1), startIndex: 6 }).turn).toBe(2);
  });

  it("deals differently for different random sources", () => {
    const a = createGame({ playerIds: ["a", "b"], rng: createRng(1) });
    const b = createGame({ playerIds: ["a", "b"], rng: createRng(2) });
    expect(a.players[0]!.hand.map((c) => c.id)).not.toEqual(b.players[0]!.hand.map((c) => c.id));
  });

  it("rejects bad player lists", () => {
    expectError(() => createGame({ playerIds: ["a"], rng: createRng(1) }), "invalid_player_count");
    expectError(
      () => createGame({ playerIds: Array.from({ length: 11 }, (_, i) => `p${i}`), rng: createRng(1) }),
      "invalid_player_count",
    );
    expectError(() => createGame({ playerIds: ["a", "a"], rng: createRng(1) }), "duplicate_player");
  });
});

describe("canPlayCard", () => {
  const table = { stack: 0, stackMin: 0, currentColor: "red" as const, topCard: num("red", 5) };

  it("matches color or number", () => {
    expect(canPlayCard(table, num("red", 2))).toBe(true);
    expect(canPlayCard(table, num("blue", 5))).toBe(true);
    expect(canPlayCard(table, num("blue", 7))).toBe(false);
    expect(canPlayCard(table, colored("skip", "red"))).toBe(true);
    expect(canPlayCard(table, colored("skip", "blue"))).toBe(false);
  });

  it("matches action cards by symbol", () => {
    const t = { ...table, topCard: colored("skip", "red") };
    expect(canPlayCard(t, colored("skip", "blue"))).toBe(true);
    expect(canPlayCard(t, colored("reverse", "blue"))).toBe(false);
    const shieldTop = { ...table, topCard: colored("shield", "red") };
    expect(canPlayCard(shieldTop, colored("shield", "green"))).toBe(true);
  });

  it("allows wilds any time there is no stack", () => {
    for (const kind of ["wild", "recoil4", "surge6", "avalanche10", "relay"] as const) {
      expect(canPlayCard(table, wild(kind))).toBe(true);
    }
  });

  it("follows the chosen color after a wild", () => {
    const t = { ...table, currentColor: "green" as const, topCard: wild() };
    expect(canPlayCard(t, num("green", 3))).toBe(true);
    expect(canPlayCard(t, num("red", 3))).toBe(false);
  });

  it("only allows equal-or-higher draw cards, Shield or Relay on a stack", () => {
    const t = { stack: 2, stackMin: 2, currentColor: "blue" as const, topCard: colored("draw2", "blue") };
    expect(canPlayCard(t, num("blue", 5))).toBe(false);
    expect(canPlayCard(t, colored("skip", "blue"))).toBe(false);
    expect(canPlayCard(t, wild())).toBe(false);
    expect(canPlayCard(t, colored("draw2", "red"))).toBe(true);
    expect(canPlayCard(t, colored("draw4", "yellow"))).toBe(true);
    expect(canPlayCard(t, wild("surge6"))).toBe(true);
    expect(canPlayCard(t, colored("shield", "green"))).toBe(true);
    expect(canPlayCard(t, wild("relay"))).toBe(true);

    const four = { ...t, stack: 6, stackMin: 4 };
    expect(canPlayCard(four, colored("draw2", "blue"))).toBe(false);
    expect(canPlayCard(four, colored("draw4", "green"))).toBe(true);
    expect(canPlayCard(four, wild("recoil4"))).toBe(true);
    expect(canPlayCard(four, wild("avalanche10"))).toBe(true);
  });
});

describe("number cards and turn order", () => {
  it("advances to the next player and sets the color", () => {
    const card = num("blue", 5);
    const s = makeState({ hands: [[card, ...spare()], spare(), spare()] });
    const next = play(s, "p0", card.id);
    expect(next.turn).toBe(1);
    expect(next.turnSeq).toBe(1);
    expect(topCard(next).id).toBe(card.id);
    expect(next.currentColor).toBe("blue");
    expect(hand(next, 0)).toHaveLength(3);
    checkInvariants(next);
  });

  it("wraps around the table", () => {
    const card = num("red", 1);
    const s = makeState({ hands: [spare(), spare(), [card, ...spare()]], turn: 2 });
    expect(play(s, "p2", card.id).turn).toBe(0);
  });

  it("skips eliminated seats", () => {
    const card = num("red", 1);
    const s = makeState({ hands: [[card, ...spare()], [], spare()], eliminated: [1] });
    expect(play(s, "p0", card.id).turn).toBe(2);
  });

  it("never modifies the input state", () => {
    const card = num("red", 1);
    const s = makeState({ hands: [[card, ...spare()], spare()] });
    const before = JSON.stringify(s);
    play(s, "p0", card.id);
    draw(makeState({ hands: [spare(), spare()] }), "p0");
    expect(JSON.stringify(s)).toBe(before);
  });
});

describe("Skip", () => {
  it("skips the next player", () => {
    const skip = colored("skip", "red");
    const s = makeState({ hands: [[skip, ...spare()], spare(), spare()] });
    expect(play(s, "p0", skip.id).turn).toBe(2);
  });

  it("skips against the direction of play when reversed", () => {
    const skip = colored("skip", "red");
    const s = makeState({ hands: [[skip, ...spare()], spare(), spare(), spare()], direction: -1 });
    expect(play(s, "p0", skip.id).turn).toBe(2);
  });

  it("gives another turn in a two-player game", () => {
    const skip = colored("skip", "red");
    const s = makeState({ hands: [[skip, ...spare()], spare()] });
    const next = play(s, "p0", skip.id);
    expect(next.turn).toBe(0);
    expect(next.turnSeq).toBe(1);
  });
});

describe("Reverse", () => {
  it("flips the direction of play", () => {
    const rev = colored("reverse", "red");
    const s = makeState({ hands: [[rev, ...spare()], spare(), spare(), spare()] });
    const next = play(s, "p0", rev.id);
    expect(next.direction).toBe(-1);
    expect(next.turn).toBe(3);
  });

  it("acts as a Skip with two players", () => {
    const rev = colored("reverse", "red");
    const next = play(makeState({ hands: [[rev, ...spare()], spare()] }), "p0", rev.id);
    expect(next.direction).toBe(-1);
    expect(next.turn).toBe(0);
  });

  it("acts as a Skip when eliminations leave two players", () => {
    const rev = colored("reverse", "red");
    const s = makeState({ hands: [[rev, ...spare()], [], spare()], eliminated: [1] });
    expect(play(s, "p0", rev.id).turn).toBe(0);
  });
});

describe("draw stacking", () => {
  it("a draw card starts a stack for the next player", () => {
    const d2 = colored("draw2", "red");
    const next = play(makeState({ hands: [[d2, ...spare()], spare(), spare()] }), "p0", d2.id);
    expect(next.stack).toBe(2);
    expect(next.stackMin).toBe(2);
    expect(next.turn).toBe(1);
  });

  it("stacks equal or higher values in any color, then the taker draws the total", () => {
    const d2 = colored("draw2", "red");
    const d4 = colored("draw4", "yellow");
    const low = colored("draw2", "blue");
    const s0 = makeState({ hands: [[d2, ...spare()], [d4, ...spare()], [low, ...spare()]] });

    const s1 = play(s0, "p0", d2.id);
    const s2 = play(s1, "p1", d4.id);
    expect(s2.stack).toBe(6);
    expect(s2.stackMin).toBe(4);
    expect(s2.currentColor).toBe("yellow");
    expect(s2.turn).toBe(2);
    expectError(() => play(s2, "p2", low.id), "illegal_card");

    const s3 = draw(s2, "p2");
    expect(hand(s3, 2)).toHaveLength(4 + 6);
    expect(s3.stack).toBe(0);
    expect(s3.stackMin).toBe(0);
    expect(s3.turn).toBe(0);
    checkInvariants(s3);
  });

  it("allows an equal value from another color", () => {
    const a = colored("draw4", "red");
    const b = colored("draw4", "green");
    const s = play(makeState({ hands: [[a, ...spare()], [b, ...spare()]] }), "p0", a.id);
    const next = play(s, "p1", b.id);
    expect(next.stack).toBe(8);
  });

  it("escalates through +2, +6 and +10", () => {
    const d2 = colored("draw2", "red");
    const surge = wild("surge6");
    const aval = wild("avalanche10");
    const s0 = makeState({ hands: [[d2, num("blue", 1)], [surge, ...spare()], [aval, ...spare()]] });

    const s1 = play(s0, "p0", d2.id, { declareLastCard: true });
    const s2 = play(s1, "p1", surge.id, { color: "green" });
    expect(s2.stack).toBe(8);
    expect(s2.stackMin).toBe(6);
    expect(s2.currentColor).toBe("green");
    const s3 = play(s2, "p2", aval.id, { color: "blue" });
    expect(s3.stack).toBe(18);
    expect(s3.turn).toBe(0);

    // 1 + 18 = 19 cards: one below the overload threshold.
    const s4 = draw(s3, "p0");
    expect(hand(s4, 0)).toHaveLength(OVERLOAD_THRESHOLD - 1);
    expect(s4.players[0]!.eliminated).toBe(false);
    expect(s4.turn).toBe(1);
    checkInvariants(s4);
  });

  it("does not allow ordinary cards on a stack", () => {
    const red = num("red", 9);
    const s = makeState({ hands: [[red, ...spare()], spare()], top: colored("draw2", "red"), stack: 2, stackMin: 2 });
    expectError(() => play(s, "p0", red.id), "illegal_card");
  });
});

describe("Recoil +4", () => {
  it("adds 4 and sends the stack back the other way", () => {
    const d2 = colored("draw2", "red");
    const recoil = wild("recoil4");
    const s0 = makeState({ hands: [[d2, ...spare()], [recoil, ...spare()], spare(), spare()] });
    const s1 = play(s0, "p0", d2.id);
    const s2 = play(s1, "p1", recoil.id, { color: "blue" });
    expect(s2.stack).toBe(6);
    expect(s2.stackMin).toBe(4);
    expect(s2.direction).toBe(-1);
    expect(s2.turn).toBe(0);
    expect(s2.currentColor).toBe("blue");
  });

  it("starts a stack aimed at the previous player when there is none", () => {
    const recoil = wild("recoil4");
    const s = play(makeState({ hands: [[recoil, ...spare()], spare(), spare(), spare()] }), "p0", recoil.id, {
      color: "red",
    });
    expect(s.stack).toBe(4);
    expect(s.turn).toBe(3);
  });

  it("two players: flips direction, but the stack goes to the opponent; you don't play again", () => {
    const recoil = wild("recoil4");
    const s = play(makeState({ hands: [[recoil, ...spare()], spare()] }), "p0", recoil.id, { color: "green" });
    expect(s.direction).toBe(-1);
    expect(s.stack).toBe(4);
    expect(s.stackMin).toBe(4);
    expect(s.turn).toBe(1); // unlike a plain Reverse, which would give p0 another turn
    const taken = draw(s, "p1");
    expect(hand(taken, 1)).toHaveLength(spare().length + 4);
    expect(taken.turn).toBe(0);
  });

  it("two players: on a +2 stack it adds 4 and sends the stack back to the opponent", () => {
    const d2 = colored("draw2", "red");
    const recoil = wild("recoil4");
    const s1 = play(makeState({ hands: [[d2, ...spare()], [recoil, ...spare()]] }), "p0", d2.id);
    const s2 = play(s1, "p1", recoil.id, { color: "blue" });
    expect(s2.stack).toBe(6);
    expect(s2.turn).toBe(0);
    expect(canPlayCard(tableOf(s2), colored("draw2", "blue"))).toBe(false); // must be 4 or more now
    expect(canPlayCard(tableOf(s2), colored("draw4", "yellow"))).toBe(true);
  });

  it("requires a color", () => {
    const recoil = wild("recoil4");
    expectError(() => play(makeState({ hands: [[recoil, ...spare()], spare()] }), "p0", recoil.id), "color_required");
  });
});

describe("Wild Relay on a stack", () => {
  it("passes the stack on with the same total and the same minimum", () => {
    const d2 = colored("draw2", "red");
    const d4 = colored("draw4", "red");
    const relay = wild("relay");
    const s0 = makeState({ hands: [[d2, ...spare()], [d4, ...spare()], [relay, ...spare()], spare()] });
    const s2 = play(play(s0, "p0", d2.id), "p1", d4.id);
    const s3 = play(s2, "p2", relay.id, { color: "green" });
    expect(s3.stack).toBe(6);
    expect(s3.stackMin).toBe(4);
    expect(s3.turn).toBe(3);
    expect(s3.currentColor).toBe("green");
    expect(canPlayCard(tableOf(s3), colored("draw2", "green"))).toBe(false);
  });
});

describe("Shield", () => {
  it("cancels the whole stack and takes its own color", () => {
    const d2 = colored("draw2", "red");
    const d4 = colored("draw4", "red");
    const shield = colored("shield", "yellow");
    const s0 = makeState({ hands: [[d2, ...spare()], [d4, ...spare()], [shield, ...spare()]] });
    const s2 = play(play(s0, "p0", d2.id), "p1", d4.id);
    const before = hand(s2, 2).length;

    const s3 = play(s2, "p2", shield.id);
    expect(s3.stack).toBe(0);
    expect(s3.stackMin).toBe(0);
    expect(s3.currentColor).toBe("yellow");
    expect(s3.turn).toBe(0);
    expect(hand(s3, 2)).toHaveLength(before - 1);
    // Normal play resumes on yellow.
    expect(canPlayCard(tableOf(s3), num("yellow", 2))).toBe(true);
  });

  it("is a plain colored card when there is no stack", () => {
    const red = colored("shield", "red");
    const blue = colored("shield", "blue");
    const s = makeState({ hands: [[red, blue, ...spare()], spare()] });
    expectError(() => play(s, "p0", blue.id), "illegal_card");
    const next = play(s, "p0", red.id);
    expect(next.turn).toBe(1);
    expect(next.stack).toBe(0);
  });
});

describe("Relay", () => {
  it("passes a stack on unchanged", () => {
    const d4 = colored("draw4", "red");
    const relay = wild("relay");
    const s0 = makeState({ hands: [[d4, ...spare()], [relay, ...spare()], spare()] });
    const s1 = play(s0, "p0", d4.id);
    const s2 = play(s1, "p1", relay.id, { color: "green" });
    expect(s2.stack).toBe(4);
    expect(s2.stackMin).toBe(4);
    expect(s2.turn).toBe(2);
    expect(s2.currentColor).toBe("green");
    expect(hand(s2, 1)).toHaveLength(3);
  });

  it("swaps one random card with the chosen player outside a stack", () => {
    const relay = wild("relay");
    const mine = [num("blue", 1), num("blue", 2)];
    const theirs = [num("green", 1), num("green", 2), num("green", 3)];
    const s = makeState({ hands: [[relay, ...mine], theirs, spare()] });
    const next = play(s, "p0", relay.id, { color: "blue", targetId: "p1" });

    expect(hand(next, 0)).toHaveLength(2);
    expect(hand(next, 1)).toHaveLength(3);
    const mineIds = new Set(mine.map((c) => c.id));
    const theirIds = new Set(theirs.map((c) => c.id));
    expect(hand(next, 0).filter((c) => theirIds.has(c.id))).toHaveLength(1);
    expect(hand(next, 1).filter((c) => mineIds.has(c.id))).toHaveLength(1);
    expect(hand(next, 2)).toHaveLength(3);
    expect(next.currentColor).toBe("blue");
    expect(next.turn).toBe(1);
    checkInvariants(next);
  });

  it("needs a valid target outside a stack", () => {
    const relay = wild("relay");
    const s = makeState({ hands: [[relay, ...spare()], spare(), [], spare()], eliminated: [2] });
    expectError(() => play(s, "p0", relay.id, { color: "red" }), "target_required");
    expectError(() => play(s, "p0", relay.id, { color: "red", targetId: "p0" }), "invalid_target");
    expectError(() => play(s, "p0", relay.id, { color: "red", targetId: "p2" }), "invalid_target");
    expectError(() => play(s, "p0", relay.id, { color: "red", targetId: "nobody" }), "invalid_target");
  });

  it("needs no target when it is the last card", () => {
    const relay = wild("relay");
    const next = play(makeState({ hands: [[relay], spare()] }), "p0", relay.id, { color: "red" });
    expect(next.winnerId).toBe("p0");
  });
});

describe("Sweep", () => {
  it("discards every other card of its color", () => {
    const sweep = colored("sweep", "red");
    const keep = [num("blue", 4), num("green", 2)];
    const s = makeState({ hands: [[sweep, num("red", 1), num("red", 9), ...keep], spare()] });
    const next = play(s, "p0", sweep.id);
    expect(hand(next, 0).map((c) => c.id)).toEqual(keep.map((c) => c.id));
    expect(topCard(next).id).toBe(sweep.id);
    expect(next.discardPile).toHaveLength(4);
    expect(next.turn).toBe(1);
    checkInvariants(next);
  });

  it("wins immediately if it empties the hand", () => {
    const sweep = colored("sweep", "red");
    const next = play(makeState({ hands: [[sweep, num("red", 1), num("red", 2)], spare()] }), "p0", sweep.id);
    expect(next.winnerId).toBe("p0");
  });

  it("opens the Last card window when one card is left", () => {
    const sweep = colored("sweep", "red");
    const next = play(
      makeState({ hands: [[sweep, num("red", 1), num("blue", 2)], spare()] }),
      "p0",
      sweep.id,
      {},
      1000,
    );
    expect(next.pendingLastCards).toEqual([{ playerId: "p0", ...window(1000) }]);
  });
});

describe("wild cards", () => {
  it("require a valid color", () => {
    const w = wild();
    const s = makeState({ hands: [[w, ...spare()], spare()] });
    expectError(() => play(s, "p0", w.id), "color_required");
    expectError(() => play(s, "p0", w.id, { color: "purple" as never }), "color_required");
    expect(play(s, "p0", w.id, { color: "green" }).currentColor).toBe("green");
  });

  it("cannot be played on a stack unless it is a draw card or Relay", () => {
    const w = wild();
    const s = makeState({ hands: [[w, ...spare()], spare()], top: colored("draw2", "red"), stack: 2, stackMin: 2 });
    expectError(() => play(s, "p0", w.id, { color: "red" }), "illegal_card");
  });
});

describe("drawing one card at a time", () => {
  it("adds exactly one card per press and never plays it automatically", () => {
    const red9 = num("red", 9);
    const s = makeState({ hands: [spare(), spare(), spare()], draw: [red9, num("red", 1)] });
    const next = draw(s, "p0");
    expect(hand(next, 0)).toHaveLength(4);
    expect(hand(next, 0).at(-1)!.id).toBe(red9.id);
    expect(topCard(next).number).toBe(5); // still the old top card
    expect(next.drawPile).toHaveLength(1);
    expect(next.turn).toBe(0);
    expect(next.forcedCardId).toBe(red9.id);
  });

  it("keeps the turn after an unplayable card so the player can draw again", () => {
    const s = makeState({ hands: [spare(), spare(), spare()], draw: [num("blue", 1), num("blue", 2), num("red", 4)] });
    const once = draw(s, "p0");
    expect(hand(once, 0)).toHaveLength(4);
    expect(once.turn).toBe(0);
    expect(once.forcedCardId).toBeNull();
    const twice = draw(once, "p0");
    expect(hand(twice, 0)).toHaveLength(5);
    expect(twice.turn).toBe(0);
    const third = draw(twice, "p0");
    expect(third.forcedCardId).toBe(hand(third, 0).at(-1)!.id); // red 4 matches
    expect(third.turn).toBe(0);
    expect(third.turnSeq).toBe(s.turnSeq); // the turn never changed hands
  });

  it("blocks further drawing and other cards once a playable card is drawn", () => {
    const red2 = num("red", 2);
    const other = num("red", 7);
    const s = makeState({ hands: [[other, ...spare()], spare()], draw: [red2, num("blue", 3)] });
    const forced = draw(s, "p0");
    expectError(() => draw(forced, "p0"), "must_play_drawn_card");
    expectError(() => play(forced, "p0", other.id), "must_play_drawn_card");
    const done = play(forced, "p0", red2.id);
    expect(topCard(done).id).toBe(red2.id);
    expect(done.turn).toBe(1);
    expect(done.forcedCardId).toBeNull();
  });

  it("applies a drawn action card's effect only when the player plays it", () => {
    const skip = colored("skip", "red");
    const drawn = draw(makeState({ hands: [spare(), spare(), spare()], draw: [skip] }), "p0");
    expect(drawn.turn).toBe(0);
    expect(play(drawn, "p0", skip.id).turn).toBe(2);

    const d2 = colored("draw2", "red");
    const drawn2 = draw(makeState({ hands: [spare(), spare(), spare()], draw: [d2] }), "p0");
    expect(drawn2.stack).toBe(0);
    const stacked = play(drawn2, "p0", d2.id);
    expect(stacked.stack).toBe(2);
    expect(stacked.turn).toBe(1);
  });

  it("a drawn wild waits for the player to play it with a color", () => {
    const w = wild();
    const other = num("blue", 3);
    const s = makeState({ hands: [[other, ...spare()], spare()], draw: [w, num("red", 1)] });
    const forced = draw(s, "p0");
    expect(forced.forcedCardId).toBe(w.id);
    expect(forced.turn).toBe(0);
    expectError(() => play(forced, "p0", other.id), "must_play_drawn_card");
    expectError(() => play(forced, "p0", w.id), "color_required");
    const done = play(forced, "p0", w.id, { color: "green" });
    expect(done.currentColor).toBe("green");
    expect(done.turn).toBe(1);
  });

  it("asks for a Relay target when the drawn card is a Relay", () => {
    const relay = wild("relay");
    const forced = draw(makeState({ hands: [spare(), spare()], draw: [relay] }), "p0");
    expect(forced.forcedCardId).toBe(relay.id);
    expectError(() => play(forced, "p0", relay.id, { color: "red" }), "target_required");
    const done = play(forced, "p0", relay.id, { color: "red", targetId: "p1" });
    expect(done.turn).toBe(1);
  });

  it("taking a draw stack draws the whole penalty and ends the turn", () => {
    const s = makeState({ hands: [spare(), spare(), spare()], stack: 6, stackMin: 6, top: wild("surge6") });
    const next = draw(s, "p0");
    expect(hand(next, 0)).toHaveLength(3 + 6);
    expect(next.stack).toBe(0);
    expect(next.turn).toBe(1);
    expect(next.forcedCardId).toBeNull();
  });

  it("reshuffles the discard pile, keeping its top card, when the draw pile is empty", () => {
    const s = makeState({
      hands: [spare(), spare()],
      draw: [],
      discardBelow: [num("blue", 1), num("blue", 2), num("blue", 3)],
    });
    const top = topCard(s);
    const next = draw(s, "p0");
    expect(hand(next, 0)).toHaveLength(4);
    expect(next.discardPile.map((c) => c.id)).toEqual([top.id]);
    expect(next.drawPile).toHaveLength(2);
    checkInvariants(next);
  });

  it("passes the turn when there is nothing left to draw", () => {
    const next = draw(makeState({ hands: [spare(), spare()], draw: [] }), "p0");
    expect(hand(next, 0)).toHaveLength(3);
    expect(next.turn).toBe(1);
  });
});

describe("illegal actions", () => {
  const card = num("red", 1);
  const s = makeState({ hands: [[card, ...spare()], [num("red", 2), ...spare()]] });

  it("rejects moves out of turn", () => {
    expectError(() => play(s, "p1", hand(s, 1)[0]!.id), "not_your_turn");
    expectError(() => draw(s, "p1"), "not_your_turn");
  });

  it("rejects cards the player does not hold", () => {
    expectError(() => play(s, "p0", hand(s, 1)[0]!.id), "card_not_in_hand");
  });

  it("rejects cards that do not match", () => {
    expectError(() => play(s, "p0", hand(s, 0)[1]!.id), "illegal_card");
  });

  it("rejects unknown players", () => {
    expectError(() => play(s, "ghost", card.id), "unknown_player");
  });
});

describe("Last card", () => {
  const oneLeft = (at = 1000, players = 3) => {
    const red7 = num("red", 7);
    const hands = [[red7, num("blue", 1)], ...Array.from({ length: players - 1 }, () => spare())];
    return play(makeState({ hands }), "p0", red7.id, {}, at);
  };
  it("is catchable immediately: no protected period", () => {
    const s = oneLeft();
    expect(s.pendingLastCards).toEqual([{ playerId: "p0", since: 1000 }]);
    const caught = catchLast(s, "p1", "p0", 1000);
    expect(hand(caught, 0)).toHaveLength(3);
    expect(caught.pendingLastCards).toHaveLength(0);
    expect(caught.lastCatch).toEqual({ catcherId: "p1", targetId: "p0", at: 1000 });
    expect(caught.turn).toBe(s.turn); // catching never changes whose turn it is
    checkInvariants(caught);
  });

  it("never expires and never penalizes by itself", () => {
    const s = oneLeft();
    const later = tick(s, 10 * 60_000);
    expect(later.pendingLastCards).toHaveLength(1);
    expect(hand(later, 0)).toHaveLength(1);
    expect(hand(catchLast(later, "p1", "p0", 10 * 60_000), 0)).toHaveLength(3);
  });

  it("stays catchable through other players' turns until the target declares", () => {
    const red7 = num("red", 7);
    const red8 = num("red", 8);
    const s0 = makeState({ hands: [[red7, num("blue", 1)], [red8, ...spare()], spare()] });
    const s1 = play(s0, "p0", red7.id, {}, 1000);
    const s2 = play(s1, "p1", red8.id, {}, 60_000);
    expect(s2.pendingLastCards.map((p) => p.playerId)).toEqual(["p0"]);
    expect(hand(catchLast(s2, "p2", "p0", 120_000), 0)).toHaveLength(3);
    const declared = applyAction(s2, { type: "callLastCard", playerId: "p0" }, ctx(120_000));
    expectError(() => catchLast(declared, "p2", "p0", 120_001), "catch_not_available");
  });

  it("simultaneous catches: only the first one counts", () => {
    const s = catchLast(oneLeft(), "p1", "p0", 1010);
    expectError(() => catchLast(s, "p2", "p0", 1010), "catch_not_available");
    expect(hand(s, 0)).toHaveLength(3);
  });

  it("a declaration that lands first beats a catch, and vice versa", () => {
    const declared = applyAction(oneLeft(), { type: "callLastCard", playerId: "p0" }, ctx(1005));
    expect(declared.lastDeclare).toEqual({ playerId: "p0", at: 1005 });
    expectError(() => catchLast(declared, "p1", "p0", 1005), "catch_not_available");
    const caught = catchLast(oneLeft(), "p1", "p0", 1005);
    // Three cards now: the late press is refused, and nothing is drawn twice.
    expectError(() => applyAction(caught, { type: "callLastCard", playerId: "p0" }, ctx(1006)), "cannot_call_last_card");
    expect(hand(caught, 0)).toHaveLength(3);
  });

  it("refuses catching yourself, eliminated catchers and players with more cards", () => {
    const s = oneLeft();
    expectError(() => catchLast(s, "p0", "p0", 2000), "invalid_target");
    expectError(() => catchLast(s, "p1", "p2", 2000), "catch_not_available");
    const out = structuredClone(s);
    out.players[1]!.eliminated = true;
    expectError(() => catchLast(out, "p1", "p0", 2000), "unknown_player");
  });

  it("no catches once the round is over", () => {
    const s = structuredClone(oneLeft());
    s.winnerId = "p2";
    expectError(() => catchLast(s, "p1", "p0", 2000), "round_over");
    expect(tick(s, 2000).pendingLastCards).toHaveLength(0);
  });

  it("is safe once declared, even off-turn", () => {
    const red7 = num("red", 7);
    const s = play(makeState({ hands: [[red7, num("blue", 1)], spare()] }), "p0", red7.id, {}, 1000);
    const called = callLast(s, "p0");
    expect(called.pendingLastCards).toHaveLength(0);
    expect(hand(tick(called, 99_999), 0)).toHaveLength(1);
    expectError(() => catchLast(called, "p1", "p0", 2500), "catch_not_available");
  });

  it("can be pressed before playing the second-to-last card", () => {
    const red7 = num("red", 7);
    const s = callLast(makeState({ hands: [[red7, num("blue", 1)], spare()] }), "p0");
    expect(s.lastCardDeclared).toBe("p0");
    const played = play(s, "p0", red7.id, {}, 500);
    expect(played.pendingLastCards).toHaveLength(0);
    expect(played.lastDeclare).toEqual({ playerId: "p0", at: 500 });
  });

  it("can be declared with the play itself", () => {
    const red7 = num("red", 7);
    const s = makeState({ hands: [[red7, num("blue", 1)], spare()] });
    expect(play(s, "p0", red7.id, { declareLastCard: true }).pendingLastCards).toHaveLength(0);
  });

  it("a declaration expires at the end of the turn", () => {
    const s = makeState({ hands: [[num("blue", 1), num("blue", 2)], spare()], stack: 2, stackMin: 2, top: colored("draw2", "red") });
    expect(draw(callLast(s, "p0"), "p0").lastCardDeclared).toBeNull(); // taking the stack ends the turn
  });

  it("cannot be pressed with more cards or off-turn with two", () => {
    expectError(() => callLast(makeState({ hands: [spare(), spare()] }), "p0"), "cannot_call_last_card");
    const offTurn = makeState({ hands: [spare(), [num("blue", 1), num("blue", 2)]] });
    expectError(() => callLast(offTurn, "p1"), "cannot_call_last_card");
  });

  it("a repeated press with one card does nothing", () => {
    const s = makeState({ hands: [spare(), [num("blue", 1)]] });
    expect(callLast(s, "p1")).toEqual(s);
  });

  it("is cancelled if the player picks up cards before it expires", () => {
    const red7 = num("red", 7);
    const d2 = colored("draw2", "red");
    const s1 = play(makeState({ hands: [[red7, num("blue", 1)], [d2, ...spare()]] }), "p0", red7.id, {}, 0);
    const s2 = play(s1, "p1", d2.id);
    const s3 = draw(s2, "p0");
    expect(hand(s3, 0)).toHaveLength(3);
    expect(s3.pendingLastCards).toHaveLength(0);
    expect(hand(tick(s3, 99_999), 0)).toHaveLength(3);
  });

  it("tracks several players at once", () => {
    const a = num("red", 7);
    const b = num("red", 8);
    const s0 = makeState({ hands: [[a, num("blue", 1)], [b, num("blue", 2)], spare()] });
    const s1 = play(s0, "p0", a.id, {}, 1000);
    const s2 = play(s1, "p1", b.id, {}, 2000);
    expect(s2.pendingLastCards.map((p) => p.playerId)).toEqual(["p0", "p1"]);
    expect(tick(s2, 99_999).pendingLastCards.map((p) => p.playerId)).toEqual(["p0", "p1"]);
    const caught = catchLast(s2, "p2", "p1", 2500);
    expect(hand(caught, 1)).toHaveLength(3);
    expect(hand(caught, 0)).toHaveLength(1);
  });
});

describe("winning", () => {
  it("ends the round as soon as a hand is empty", () => {
    const red7 = num("red", 7);
    const s = play(makeState({ hands: [[red7], spare()] }), "p0", red7.id);
    expect(s.winnerId).toBe("p0");
    expect(s.pendingLastCards).toHaveLength(0);
    expectError(() => draw(s, "p1"), "round_over");
    expectError(() => play(s, "p1", hand(s, 1)[0]!.id), "round_over");
    expect(tick(s, 99_999).winnerId).toBe("p0");
  });

  it("wins immediately even with a draw card", () => {
    const d2 = colored("draw2", "red");
    const s = play(makeState({ hands: [[d2], spare()] }), "p0", d2.id);
    expect(s.winnerId).toBe("p0");
  });

  it("wins with a wild once a color is chosen", () => {
    const w = wild("avalanche10");
    expect(play(makeState({ hands: [[w], spare()] }), "p0", w.id, { color: "red" }).winnerId).toBe("p0");
  });
});

describe("overload elimination", () => {
  const stackSpec = { top: wild("surge6"), color: "red" as const, stack: 6, stackMin: 6 };

  it("eliminates a player who reaches 20 cards and returns their cards to the draw pile", () => {
    const s = makeState({ hands: [blues(15), spare(), spare()], ...stackSpec });
    const drawBefore = s.drawPile.length;
    const next = draw(s, "p0");
    expect(next.players[0]!.eliminated).toBe(true);
    expect(hand(next, 0)).toHaveLength(0);
    expect(next.drawPile).toHaveLength(drawBefore - 6 + 21);
    expect(next.turn).toBe(1);
    expect(next.winnerId).toBeNull();
    checkInvariants(next);
  });

  it("keeps a player with 19 cards", () => {
    const next = draw(makeState({ hands: [blues(13), spare()], ...stackSpec }), "p0");
    expect(hand(next, 0)).toHaveLength(19);
    expect(next.players[0]!.eliminated).toBe(false);
  });

  it("eliminates a player whose single draw takes them to 20 cards", () => {
    const s = makeState({ hands: [blues(19), spare(), spare()], draw: blues(3) });
    const next = draw(s, "p0");
    expect(next.players[0]!.eliminated).toBe(true);
    expect(next.turn).toBe(1);
  });

  it("the last player standing wins", () => {
    const next = draw(makeState({ hands: [blues(15), spare()], ...stackSpec }), "p0");
    expect(next.winnerId).toBe("p1");
  });

  it("play continues around eliminated seats", () => {
    const s1 = draw(makeState({ hands: [spare(), blues(15), spare()], turn: 1, ...stackSpec }), "p1");
    expect(s1.players[1]!.eliminated).toBe(true);
    expect(s1.turn).toBe(2);
    const red = num("red", 3);
    const s2 = { ...s1, players: s1.players.map((p, i) => (i === 2 ? { ...p, hand: [red, ...p.hand] } : p)) };
    const s3 = play({ ...s2, currentColor: "red" as const }, "p2", red.id);
    expect(s3.turn).toBe(0);
    expect(s3.players.map((p) => p.id)).toEqual(["p0", "p1", "p2"]);
  });
});
