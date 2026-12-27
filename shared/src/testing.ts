/**
 * Test-only helpers: build exact game states and run bot-vs-bot simulations.
 * Not exported from index.ts.
 */
import { BOT_PROFILES, type Difficulty, between, chooseBotAction } from "./bot.js";
import type { Card, CardKind, Color } from "./cards.js";
import { type ActionContext, type GameState, applyAction, countCards, createGame } from "./engine.js";
import { type Rng, createRng } from "./rng.js";
import { LAST_CARD_CATCH_MS, LAST_CARD_PROTECT_MS, OVERLOAD_THRESHOLD } from "./rules.js";
import { viewFor } from "./view.js";

let nextId = 0;

export function card(kind: CardKind, color: Color | null = null, number: number | null = null): Card {
  return { id: `t${nextId++}`, kind, color, number };
}
export const num = (color: Color, n: number) => card("number", color, n);
export const colored = (kind: Exclude<CardKind, "number">, color: Color) => card(kind, color);
export const wild = (kind: "wild" | "recoil4" | "surge6" | "avalanche10" | "relay" = "wild") => card(kind, null);

/** `count` blue number cards that never match a red 5. */
export function blues(count: number): Card[] {
  const values = [1, 2, 3, 4, 6, 7, 8, 9];
  return Array.from({ length: count }, (_, i) => num("blue", values[i % values.length]!));
}

export interface StateSpec {
  /** One hand per seat; player ids are p0, p1, … */
  hands: Card[][];
  /** Top of the discard pile. Defaults to a red 5. */
  top?: Card;
  /** Defaults to the top card's color, or red. */
  color?: Color;
  /** Cards in the order they will be drawn (first element drawn first). Defaults to 30 green 8s. */
  draw?: Card[];
  /** Cards under the top card in the discard pile. */
  discardBelow?: Card[];
  turn?: number;
  direction?: 1 | -1;
  stack?: number;
  stackMin?: number;
  eliminated?: number[];
}

export function makeState(spec: StateSpec): GameState {
  const top = spec.top ?? num("red", 5);
  const draw = spec.draw ?? Array.from({ length: 30 }, () => num("green", 8));
  const state: GameState = {
    players: spec.hands.map((hand, i) => ({
      id: `p${i}`,
      hand,
      eliminated: spec.eliminated?.includes(i) ?? false,
    })),
    drawPile: [...draw].reverse(),
    discardPile: [...(spec.discardBelow ?? []), top],
    currentColor: spec.color ?? top.color ?? "red",
    turn: spec.turn ?? 0,
    direction: spec.direction ?? 1,
    stack: spec.stack ?? 0,
    stackMin: spec.stackMin ?? 0,
    forcedCardId: null,
    lastCardDeclared: null,
    pendingLastCards: [],
    lastCatch: null,
    lastDeclare: null,
    winnerId: null,
    turnSeq: 0,
    deckSize: 0,
  };
  state.deckSize = countCards(state);
  return state;
}

export function ctx(now = 0, seed = 1): ActionContext {
  return { rng: createRng(seed), now };
}

/** Throws if the state breaks a rule that must always hold. */
export function checkInvariants(state: GameState): void {
  if (countCards(state) !== state.deckSize) {
    throw new Error(`Card count ${countCards(state)} != deck size ${state.deckSize}`);
  }
  const ids = new Set<string>();
  const all = [...state.drawPile, ...state.discardPile, ...state.players.flatMap((p) => p.hand)];
  for (const c of all) {
    if (ids.has(c.id)) throw new Error(`Duplicate card ${c.id}`);
    ids.add(c.id);
  }
  const active = state.players.filter((p) => !p.eliminated);
  if (active.length === 0) throw new Error("No active players");
  for (const [i, p] of state.players.entries()) {
    if (p.eliminated && p.hand.length > 0) throw new Error(`Eliminated ${p.id} still holds cards`);
    const awaitingForcedPlay = state.forcedCardId !== null && i === state.turn;
    if (!p.eliminated && p.hand.length >= OVERLOAD_THRESHOLD && !awaitingForcedPlay) {
      throw new Error(`${p.id} holds ${p.hand.length} cards but was not eliminated`);
    }
  }
  if (state.winnerId === null && state.players[state.turn]?.eliminated !== false) {
    throw new Error("Turn points at an eliminated or missing seat");
  }
}

export const difficultyOf = (playerId: string): Difficulty =>
  Number(playerId.slice(1)) % 2 === 0 ? "easy" : "hard";

/** One bot turn for whoever's turn it is, then Last card presses and a tick. */
export function botStep(state: GameState, rng: Rng, now: number): GameState {
  const current = state.players[state.turn]!;
  const action = chooseBotAction(viewFor(state, current.id), difficultyOf(current.id), rng);
  if (!action) throw new Error(`Bot ${current.id} had no move on its own turn`);
  let next = applyAction(state, action, { rng, now });

  // Same reaction model as the session: the owner may declare, others may try to catch.
  for (const pending of [...next.pendingLastCards]) {
    if (next.winnerId !== null) break;
    const start = pending.protectedUntil - LAST_CARD_PROTECT_MS;
    const ownerProfile = BOT_PROFILES[difficultyOf(pending.playerId)];
    const declareAt = rng() < ownerProfile.declare ? start + between(ownerProfile.declareDelay, rng) : Infinity;
    let catchAt = Infinity;
    let catcher: string | null = null;
    for (const p of next.players) {
      if (p.id === pending.playerId || p.eliminated) continue;
      const profile = BOT_PROFILES[difficultyOf(p.id)];
      if (rng() >= profile.catchChance) continue;
      const at = pending.protectedUntil + between(profile.catchDelay, rng);
      if (at < catchAt) {
        catchAt = at;
        catcher = p.id;
      }
    }
    if (declareAt < catchAt && declareAt < pending.expiresAt) {
      next = applyAction(next, { type: "callLastCard", playerId: pending.playerId }, { rng, now: declareAt });
    } else if (catcher && catchAt < pending.expiresAt) {
      next = applyAction(next, { type: "catchLastCard", playerId: catcher, targetId: pending.playerId }, { rng, now: catchAt });
    }
  }
  return applyAction(next, { type: "tick" }, { rng, now: now + LAST_CARD_PROTECT_MS + LAST_CARD_CATCH_MS });
}

export function simulate(playerCount: number, seed: number, maxSteps = 20_000) {
  const rng = createRng(seed);
  const playerIds = Array.from({ length: playerCount }, (_, i) => `p${i}`);
  let state = createGame({ playerIds, rng, startIndex: seed % playerCount });
  let steps = 0;
  let eliminations = 0;
  while (state.winnerId === null && steps < maxSteps) {
    steps++;
    const before = state.players.filter((p) => p.eliminated).length;
    state = botStep(state, rng, steps * 10_000);
    eliminations += state.players.filter((p) => p.eliminated).length - before;
    checkInvariants(state);
  }
  return { state, steps, eliminations };
}
