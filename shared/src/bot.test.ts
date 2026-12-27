import { describe, expect, it } from "vitest";
import { EASY_BOT_LAST_CARD_CHANCE, botCallsLastCard, chooseBotAction } from "./bot.js";
import type { Card } from "./cards.js";
import { type GameState, applyAction, createGame, tableOf } from "./engine.js";
import { createRng } from "./rng.js";
import { canPlayCard } from "./rules.js";
import { blues, colored, ctx, makeState, num, wild } from "./testing.js";
import { viewFor } from "./view.js";

const hard = (s: GameState, id = "p0") => chooseBotAction(viewFor(s, id), "hard", createRng(1));
const easy = (s: GameState, id = "p0", seed = 1) => chooseBotAction(viewFor(s, id), "easy", createRng(seed));

const onStack = (hand: Card[]) =>
  makeState({ hands: [hand, blues(5), blues(5)], top: colored("draw2", "red"), stack: 2, stackMin: 2 });

describe("bots: basics", () => {
  it("only act on their own turn and before the round ends", () => {
    const s = makeState({ hands: [[num("red", 1)], blues(3)] });
    expect(hard(s, "p1")).toBeNull();
    expect(easy(s, "p1")).toBeNull();
    const won = applyAction(s, { type: "play", playerId: "p0", cardId: s.players[0]!.hand[0]!.id }, ctx());
    expect(hard(won, "p1")).toBeNull();
  });

  it("draw when nothing is playable", () => {
    const s = makeState({ hands: [blues(4), blues(4)] });
    expect(hard(s)).toEqual({ type: "draw", playerId: "p0" });
    expect(easy(s)).toEqual({ type: "draw", playerId: "p0" });
  });

  it("easy bots always choose a legal card", () => {
    for (let seed = 0; seed < 100; seed++) {
      const s = createGame({ playerIds: ["a", "b", "c"], rng: createRng(seed) });
      const id = s.players[s.turn]!.id;
      const action = easy(s, id, seed);
      if (!action) throw new Error("easy bot returned no move on its turn");
      if (action.type === "play") {
        const cardId = action.cardId;
        const card = s.players[s.turn]!.hand.find((c) => c.id === cardId)!;
        expect(canPlayCard(tableOf(s), card)).toBe(true);
      }
      expect(() => applyAction(s, action, ctx(0, seed))).not.toThrow();
    }
  });

  it("play a forced drawn card and pick a color", () => {
    const w = wild();
    const s = makeState({ hands: [[num("red", 1), w, ...blues(2)], blues(3)] });
    s.forcedCardId = w.id;
    for (const action of [hard(s), easy(s)]) {
      expect(action).toMatchObject({ type: "play", cardId: w.id });
      expect(action && action.type === "play" && action.color).toBeTruthy();
    }
  });
});

describe("hard bot: draw stacks", () => {
  it("passes the stack on with the smallest legal draw card", () => {
    const d4 = colored("draw4", "red");
    expect(hard(onStack([wild("avalanche10"), d4, colored("shield", "blue"), wild("surge6")]))).toMatchObject({
      cardId: d4.id,
    });
  });

  it("prefers Relay over Shield when it has no draw card", () => {
    const relay = wild("relay");
    const action = hard(onStack([colored("shield", "blue"), relay, num("blue", 1)]));
    expect(action).toMatchObject({ type: "play", cardId: relay.id, color: "blue" });
    expect(action && action.type === "play" && action.targetId).toBeFalsy();
  });

  it("uses Shield when that is the only defence", () => {
    const shield = colored("shield", "blue");
    expect(hard(onStack([num("blue", 1), shield]))).toMatchObject({ cardId: shield.id });
  });

  it("takes the stack when it cannot respond", () => {
    expect(hard(onStack([num("blue", 1), wild()]))).toEqual({ type: "draw", playerId: "p0" });
  });
});

describe("hard bot: normal play", () => {
  it("attacks when the next player is close to winning", () => {
    const skip = colored("skip", "red");
    const threatened = makeState({ hands: [[num("red", 3), num("red", 4), skip], blues(2), blues(5)] });
    expect(hard(threatened)).toMatchObject({ cardId: skip.id });

    const relaxed = makeState({ hands: [[num("red", 3), num("red", 4), skip], blues(5), blues(5)] });
    expect(hard(relaxed)).toMatchObject({ cardId: relaxed.players[0]!.hand[0]!.id });
  });

  it("saves draw cards unless the next player is about to win", () => {
    const d2 = colored("draw2", "red");
    const red3 = num("red", 3);
    expect(hard(makeState({ hands: [[d2, red3], blues(5)] }))).toMatchObject({ cardId: red3.id });
    expect(hard(makeState({ hands: [[d2, red3], blues(1)] }))).toMatchObject({ cardId: d2.id });
  });

  it("uses Sweep to clear several cards", () => {
    const sweep = colored("sweep", "red");
    const s = makeState({ hands: [[num("red", 3), sweep, num("red", 1), num("red", 2), num("blue", 9)], blues(5)] });
    expect(hard(s)).toMatchObject({ cardId: sweep.id });
  });

  it("chooses the color it holds most of", () => {
    const w = wild();
    const s = makeState({ hands: [[w, num("blue", 1), num("blue", 2), num("green", 3)], blues(5)] });
    expect(hard(s)).toMatchObject({ cardId: w.id, color: "blue" });
  });

  it("aims Relay at the opponent with the fewest cards", () => {
    const relay = wild("relay");
    const s = makeState({ hands: [[relay, num("blue", 1), num("blue", 2)], blues(6), blues(2)] });
    expect(hard(s)).toMatchObject({ cardId: relay.id, targetId: "p2" });
    const easyMove = easy(s);
    expect(easyMove?.type).toBe("play");
    expect(["p1", "p2"]).toContain(easyMove?.type === "play" ? easyMove.targetId : undefined);
  });

  it("declares Last card when going down to one card", () => {
    const red3 = num("red", 3);
    expect(hard(makeState({ hands: [[red3, num("blue", 1)], blues(5)] }))).toMatchObject({
      cardId: red3.id,
      declareLastCard: true,
    });
    const sweep = colored("sweep", "red");
    expect(hard(makeState({ hands: [[sweep, num("red", 1), num("blue", 2)], blues(5)] }))).toMatchObject({
      cardId: sweep.id,
      declareLastCard: true,
    });
  });
});

describe("bots: Last card during the grace period", () => {
  const pending = () => {
    const s = makeState({ hands: [blues(3), [num("blue", 1)]] });
    s.pendingLastCards = [{ playerId: "p1", deadline: 3000 }];
    return s;
  };

  it("hard bots always press it", () => {
    expect(botCallsLastCard(viewFor(pending(), "p1"), "hard", () => 0.99)).toBe(true);
  });

  it("easy bots sometimes forget", () => {
    expect(botCallsLastCard(viewFor(pending(), "p1"), "easy", () => EASY_BOT_LAST_CARD_CHANCE - 0.01)).toBe(true);
    expect(botCallsLastCard(viewFor(pending(), "p1"), "easy", () => EASY_BOT_LAST_CARD_CHANCE + 0.01)).toBe(false);
  });

  it("do nothing without a pending Last card", () => {
    expect(botCallsLastCard(viewFor(pending(), "p0"), "hard", () => 0)).toBe(false);
  });
});

describe("bots never see hidden cards", () => {
  it("decide identically whatever opponents and the draw pile hold", () => {
    const mine = [num("red", 3), colored("skip", "red"), wild("relay"), num("blue", 7)];
    const a = makeState({ hands: [mine, blues(4), blues(2)] });
    const b = makeState({
      hands: [mine, [wild("avalanche10"), wild(), num("red", 5), num("red", 6)], [colored("draw4", "red"), num("red", 1)]],
      draw: [wild("surge6"), num("red", 9)],
    });
    for (const difficulty of ["easy", "hard"] as const) {
      expect(chooseBotAction(viewFor(a, "p0"), difficulty, createRng(5))).toEqual(
        chooseBotAction(viewFor(b, "p0"), difficulty, createRng(5)),
      );
    }
  });

  it("receive a view with no opponent cards or draw pile contents", () => {
    const s = createGame({ playerIds: ["p0", "p1", "p2"], rng: createRng(4) });
    const text = JSON.stringify(viewFor(s, "p0"));
    for (const c of [...s.players[1]!.hand, ...s.players[2]!.hand, ...s.drawPile]) {
      expect(text).not.toContain(`"${c.id}"`);
    }
  });
});
