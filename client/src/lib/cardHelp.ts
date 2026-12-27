import {
  type Card,
  type CardKind,
  LAST_CARD_PENALTY,
  OVERLOAD_THRESHOLD,
  drawValue,
} from "@gc/shared";

/**
 * Plain-language rules for each card. Shown only on request (the question mark during
 * play, and the How to play page), never automatically, and never as advice.
 *
 * Wording that depends on the engine is generated from it: the draw values come from
 * drawValue(), and timings and thresholds from the shared rule constants. cardHelp.test.ts
 * checks the stacking claims against the engine's canPlayCard().
 */
export interface CardHelp {
  name: string;
  does: string;
  when: string;
  /** Wild cards: how the color is chosen. */
  color?: string;
  /** Whether and how it can be played on a draw stack. */
  stack: string;
  /** What the next player faces. */
  next: string;
  twoPlayer?: string;
}

/** The draw cards in increasing value, with the names used everywhere in the app. */
export const DRAW_CARDS: { kind: CardKind; name: string }[] = [
  { kind: "draw2", name: "+2" },
  { kind: "draw4", name: "+4" },
  { kind: "recoil4", name: "Wild Reverse +4" },
  { kind: "surge6", name: "Wild +6" },
  { kind: "avalanche10", name: "Wild +10" },
];

export const WILD_KINDS = ["wild", "recoil4", "surge6", "avalanche10", "relay"] as const;

export const WILD_NAMES: Record<(typeof WILD_KINDS)[number], string> = {
  wild: "Wild",
  recoil4: "Wild Reverse +4",
  surge6: "Wild +6",
  avalanche10: "Wild +10",
  relay: "Wild Relay",
};

/** Draw cards this card may be played on top of (as the most recent draw card of a stack). */
export function stacksOn(kind: CardKind): CardKind[] {
  const value = drawValue({ kind });
  if (value === 0) return [];
  return DRAW_CARDS.filter((d) => drawValue(d) <= value).map((d) => d.kind);
}

/** Draw cards that may follow this one on a stack. */
export function followedBy(kind: CardKind): CardKind[] {
  const value = drawValue({ kind });
  return DRAW_CARDS.filter((d) => drawValue(d) >= value).map((d) => d.kind);
}

const nameOf = (kind: CardKind) => DRAW_CARDS.find((d) => d.kind === kind)?.name ?? kind;

/** "+2, +4 or Wild Reverse +4" */
export function listNames(kinds: CardKind[]): string {
  const names = kinds.map(nameOf);
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}

export const STACK_RULE =
  "A draw card can go on a stack only if its value is equal to or higher than the most recent draw card played on it, in any color. The running total doesn’t matter: after +2, +2, +2 (a stack of 6) another +2 is still allowed, but after a Wild +6 only Wild +6 or Wild +10 can follow.";

export const SHIELD_RULE =
  "Shield cancels the whole stack, whatever its total: nobody draws, the stack is cleared, and play continues in the Shield’s color.";

export const RELAY_RULE =
  "Wild Relay passes the stack to the next player without changing it: the total stays the same, and the next player must still match or beat the most recent draw card.";

export const TAKE_RULE = "Pressing Draw N takes the whole stack and ends your turn.";

const COLOR_CHOICE =
  "When you play it, pick one of the four colors. The next player must match that color (or play a wild). The card on the pile shows a small accent of the chosen color.";

const RESPONSES = (kind: CardKind) =>
  `add ${listNames(followedBy(kind))}, play a Shield or Wild Relay, or press Draw to take the whole stack (which ends their turn)`;

const title = (color: string | null) => (color ? color.charAt(0).toUpperCase() + color.slice(1) : "");

export function cardHelp(card: Card): CardHelp {
  const color = title(card.color);
  switch (card.kind) {
    case "number":
      return {
        name: `${color} ${card.number}`,
        does: "No special effect.",
        when: "On a card of the same color or the same number. Not on a draw stack.",
        stack: "Can’t be played on a draw stack.",
        next: "The next player takes a normal turn.",
      };
    case "skip":
      return {
        name: `${color} Skip`,
        does: "The next active player in the direction of play loses their turn.",
        when: "On the same color or on another Skip. Not on a draw stack.",
        stack: "Can’t be played on a draw stack.",
        next: "Skipped. The player after them goes next.",
        twoPlayer: "Your opponent is skipped, so you play again.",
      };
    case "reverse":
      return {
        name: `${color} Reverse`,
        does: "Reverses the direction of play.",
        when: "On the same color or on another Reverse. Not on a draw stack.",
        stack: "Can’t be played on a draw stack.",
        next: "The player on your other side, who normally plays just before you, goes next.",
        twoPlayer: "Works like a Skip: you play again.",
      };
    case "draw2":
    case "draw4": {
      const value = drawValue(card);
      return {
        name: `${color} +${value}`,
        does: `Starts a draw stack of ${value}, or adds ${value} to the stack in front of you.`,
        when: `Without a stack: on the same color or another +${value}. On a stack: if its most recent draw card was ${listNames(stacksOn(card.kind))}, in any color.`,
        stack: `Yes. Its draw value is ${value}: it goes on ${listNames(stacksOn(card.kind))}, and afterwards only ${listNames(followedBy(card.kind))} can be added.`,
        next: `The next player must ${RESPONSES(card.kind)}.`,
        twoPlayer: "Your opponent faces the stack.",
      };
    }
    case "shield":
      return {
        name: `${color} Shield`,
        does: "On a draw stack it cancels the whole penalty: nobody draws, the stack is cleared, and play continues in the Shield’s color. Without a stack it is a plain card of its color.",
        when: "On any draw stack, whatever its total or most recent card. Without a stack: on the same color or another Shield.",
        stack: "Yes: it ends the stack completely. Nobody draws.",
        next: "The next player takes a normal turn and must match the Shield’s color (or play a Shield or a wild).",
        twoPlayer: "Your opponent takes a normal turn.",
      };
    case "sweep":
      return {
        name: `${color} Sweep`,
        does: "Also discards every other card of this color from your hand. If that empties your hand, you win.",
        when: "On the same color or another Sweep. Not on a draw stack.",
        stack: "Can’t be played on a draw stack.",
        next: "The next player takes a normal turn in this color.",
      };
    case "wild":
      return {
        name: WILD_NAMES.wild,
        does: "Changes the color. It has no other effect.",
        when: "On any card, whatever the current color, when there is no draw stack. You may play it even if you hold a matching card.",
        color: COLOR_CHOICE,
        stack: "No. A standard Wild has no draw value, so it can’t be played on a draw stack.",
        next: "The next player takes a normal turn and must match your chosen color (or play a wild).",
        twoPlayer: "No difference: your opponent goes next.",
      };
    case "recoil4":
      return {
        name: WILD_NAMES.recoil4,
        does: "Adds 4 to the draw stack (or starts one at 4), reverses the direction of play, and changes the color.",
        when: `On any card when there is no stack. On a stack whose most recent draw card was ${listNames(stacksOn("recoil4"))}.`,
        color: COLOR_CHOICE,
        stack: `Yes. Its draw value is 4: it goes on ${listNames(stacksOn("recoil4"))}, and afterwards only ${listNames(followedBy("recoil4"))} can be added.`,
        next: `The direction flips first, so the stack goes to the player on your other side, who normally plays just before you. They must ${RESPONSES("recoil4")}.`,
        twoPlayer:
          "The direction still flips, but the stack goes to your opponent and you do not play again. (A plain Reverse works like a Skip with two players; Wild Reverse +4 does not.)",
      };
    case "surge6":
      return {
        name: WILD_NAMES.surge6,
        does: "Adds 6 to the draw stack (or starts one at 6) and changes the color. The direction doesn’t change.",
        when: `On any card when there is no stack. On a stack whose most recent draw card was ${listNames(stacksOn("surge6"))}.`,
        color: COLOR_CHOICE,
        stack: `Yes. Its draw value is 6: it goes on ${listNames(stacksOn("surge6"))}, and afterwards only ${listNames(followedBy("surge6"))} can be added.`,
        next: `The next player must ${RESPONSES("surge6")}.`,
        twoPlayer: "Your opponent faces the stack.",
      };
    case "avalanche10":
      return {
        name: WILD_NAMES.avalanche10,
        does: "Adds 10 to the draw stack (or starts one at 10) and changes the color. The direction doesn’t change.",
        when: "On any card, and on every draw stack.",
        color: COLOR_CHOICE,
        stack: "Yes. Its draw value is 10, the highest: it goes on any stack, and afterwards only another Wild +10 can be added.",
        next: `The next player must ${RESPONSES("avalanche10")}.`,
        twoPlayer: "Your opponent faces the stack.",
      };
    case "relay":
      return {
        name: WILD_NAMES.relay,
        does: "Without a stack: choose a color and another active player, then one random card from your hand is swapped with one random card from theirs. On a stack: passes the whole stack to the next player, unchanged.",
        when: "Any time on your turn: on any card, and on any draw stack.",
        color: `${COLOR_CHOICE} You choose a color when passing a stack too.`,
        stack: `Yes. ${RELAY_RULE} It doesn’t add to the stack and doesn’t cancel it.`,
        next: "Without a stack: a normal turn in your chosen color. On a stack: the next player in the direction of play faces the same stack.",
        twoPlayer:
          "The swap is always with your opponent, and a passed stack goes straight back to your opponent. Played as your last card it simply wins: there is no swap.",
      };
  }
}

/** Rules text for the How to play page, built from the shared constants. */
export const TURN_RULES = {
  match: "Match the top card’s color, number or symbol, or play a wild.",
  draw: "Press Draw to take exactly one card. If it can’t be played, it’s still your turn: you may draw again. If it can be played, Draw is locked and you must play that card yourself. Nothing is ever played for you.",
};

export const LAST_CARD_RULES = {
  declare:
    "When you’re down to one card, press My Last Card. You can also press it early, on your turn while holding two cards; it takes effect when you reach one.",
  catch: `Catch Last Card is available all game. Press it to see every opponent holding exactly one card who hasn’t declared, then choose one. If you choose first, they draw ${LAST_CARD_PENALTY} cards. If nobody qualifies, you’ll see a short message instead.`,
  window: "You stay catchable for as long as you hold one undeclared card: until you declare, pick up cards, or the round ends. There’s no time limit, and nobody is ever penalized automatically; only a catch costs cards.",
  order: "Declarations and catches count in the order the server receives them. If you declare first, you’re safe; if someone catches you first, you draw 2. Later presses do nothing. Bots take a moment to react, like people.",
};

export const OUT_RULES = {
  overload: `Reach ${OVERLOAD_THRESHOLD} cards and you’re out for the round. Eliminated players are skipped from then on.`,
  win: "Empty your hand to win the round straight away. If everyone else is eliminated, the last player left wins.",
};
