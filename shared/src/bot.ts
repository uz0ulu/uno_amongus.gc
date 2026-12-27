import { COLORS, type Card, type Color, drawValue, isWild } from "./cards.js";
import type { Action } from "./engine.js";
import type { Rng } from "./rng.js";
import { canPlayCard } from "./rules.js";
import { type PlayerView, nextSeatInView } from "./view.js";

export type Difficulty = "easy" | "hard";

/**
 * How each difficulty reacts. Delays are ranges in ms, chances are 0–1.
 * Easy bots are slower, forget to declare more often and rarely catch anyone;
 * hard bots are quicker and more reliable. Both use only public information.
 */
export interface ReactionProfile {
  /** Declares together with the play that leaves one card. */
  advanceDeclare: number;
  /** Otherwise, declares after reaching one card (may be too slow to beat a catch). */
  declare: number;
  declareDelay: readonly [number, number];
  /** Tries to catch an opponent who has not declared. */
  catchChance: number;
  /** Delay after the opponent reaches one card. Never instant, so people can react first. */
  catchDelay: readonly [number, number];
  /** Thinking time before a normal move. */
  turnDelay: readonly [number, number];
}

export const BOT_PROFILES: Record<Difficulty, ReactionProfile> = {
  easy: {
    advanceDeclare: 0.45,
    declare: 0.6,
    declareDelay: [600, 2800],
    catchChance: 0.3,
    catchDelay: [2200, 5000],
    turnDelay: [1100, 2100],
  },
  hard: {
    advanceDeclare: 0.85,
    declare: 0.97,
    declareDelay: [350, 1200],
    catchChance: 0.85,
    catchDelay: [1300, 2600],
    turnDelay: [750, 1350],
  },
};

/** A random time within a range. */
export function between(range: readonly [number, number], rng: Rng): number {
  return Math.round(range[0] + rng() * (range[1] - range[0]));
}

/**
 * Picks the move for the player whose view this is. Bots, and the autopilot
 * that covers a timed-out or disconnected player, only ever get a PlayerView.
 * Returns null when it is not this player's turn or the round is over.
 */
export function chooseBotAction(view: PlayerView, difficulty: Difficulty, rng: Rng): Action | null {
  if (view.winnerId !== null || view.turnPlayerId !== view.you) return null;

  if (view.forcedCardId !== null) {
    const forced = view.hand.find((c) => c.id === view.forcedCardId);
    if (forced) return playAction(view, forced, difficulty, rng);
  }

  const legal = view.hand.filter((c) => canPlayCard(view, c));
  if (legal.length === 0) return { type: "draw", playerId: view.you };

  const card = difficulty === "easy" ? pick(legal, rng) : bestCard(view, legal);
  return playAction(view, card, difficulty, rng);
}

function playAction(view: PlayerView, card: Card, difficulty: Difficulty, rng: Rng): Action {
  const action: Extract<Action, { type: "play" }> = { type: "play", playerId: view.you, cardId: card.id };
  const rest = view.hand.filter((c) => c.id !== card.id);

  if (isWild(card)) {
    action.color = difficulty === "easy" ? pick(COLORS, rng) : favoriteColor(rest, view.currentColor);
  }
  if (card.kind === "relay" && view.stack === 0) {
    const target = chooseTarget(view, difficulty, rng);
    if (target) action.targetId = target;
  }

  const left = card.kind === "sweep" ? rest.filter((c) => c.color !== card.color).length : rest.length;
  if (left === 1) action.declareLastCard = rng() < BOT_PROFILES[difficulty].advanceDeclare;
  return action;
}

/** Hard bot: score each legal card and play the best; ties go to hand order. */
function bestCard(view: PlayerView, legal: Card[]): Card {
  let best = legal[0]!;
  let bestScore = -Infinity;
  for (const card of legal) {
    const score = view.stack > 0 ? stackScore(card) : normalScore(view, card);
    if (score > bestScore) {
      best = card;
      bestScore = score;
    }
  }
  return best;
}

/** Facing a stack: pass it on with the smallest draw card, else Relay, else Shield. */
function stackScore(card: Card): number {
  const value = drawValue(card);
  if (value > 0) return 100 - value;
  if (card.kind === "relay") return 50;
  if (card.kind === "shield") return 40;
  return -1;
}

function normalScore(view: PlayerView, card: Card): number {
  const next = nextSeatInView(view, view.you);
  const threat = next.cardCount <= 2;
  const sameColor = card.color === null ? 0 : view.hand.filter((c) => c.color === card.color).length;

  switch (card.kind) {
    case "number":
      return 10 + sameColor;
    case "skip":
    case "reverse":
      return 12 + (threat ? 20 : 0);
    case "draw2":
    case "draw4":
      return 6 + (threat ? 25 : 0);
    case "sweep":
      return 10 + 8 * (sameColor - 1);
    case "shield":
      return 4;
    case "relay":
      return 2;
    case "wild":
      return 1;
    case "recoil4":
    case "surge6":
    case "avalanche10":
      return threat ? 30 : 0;
  }
}

/** The color the bot holds most of; keeps the current color on a tie or an empty hand. */
function favoriteColor(hand: Card[], current: Color): Color {
  let best = current;
  let bestCount = hand.filter((c) => c.color === current).length;
  for (const color of COLORS) {
    const count = hand.filter((c) => c.color === color).length;
    if (count > bestCount) {
      best = color;
      bestCount = count;
    }
  }
  return best;
}

function chooseTarget(view: PlayerView, difficulty: Difficulty, rng: Rng): string | null {
  const others = view.seats.filter((s) => s.id !== view.you && !s.eliminated);
  if (others.length === 0) return null;
  if (difficulty === "easy") return pick(others, rng).id;
  // Hard: swap with the opponent closest to winning, to disrupt their hand.
  return others.reduce((a, b) => (b.cardCount < a.cardCount ? b : a)).id;
}

function pick<T>(items: readonly T[], rng: Rng): T {
  return items[Math.floor(rng() * items.length)]!;
}
