import { type Card, type Color, buildDeck, deckCopiesFor, drawValue, isColor, isWild } from "./cards.js";
import { type Rng, shuffle } from "./rng.js";
import {
  HAND_SIZE,
  LAST_CARD_CATCH_MS,
  LAST_CARD_PROTECT_MS,
  LAST_CARD_PENALTY,
  MAX_PLAYERS,
  MIN_PLAYERS,
  OVERLOAD_THRESHOLD,
  type TableState,
  canPlayCard,
} from "./rules.js";

export interface PlayerState {
  id: string;
  hand: Card[];
  eliminated: boolean;
}

/** A player down to one undeclared card: protected, then catchable, then expired (no penalty). */
export interface PendingLastCard {
  playerId: string;
  /** Until this time only the player may act (declare). Catches are refused. */
  protectedUntil: number;
  /** From protectedUntil until this time, other active players may catch them. */
  expiresAt: number;
}

/** Public record of the most recent successful catch, for brief on-table feedback. */
export interface LastCatch {
  catcherId: string;
  targetId: string;
  at: number;
}

/**
 * The full, secret state of one round. Plain JSON so the server can store it
 * in SQLite and restore it after a restart. Never send it to a client: use
 * viewFor() instead.
 */
export interface GameState {
  /** Seat order. Indices never change during a round, even after eliminations. */
  players: PlayerState[];
  /** Top of the pile is the last element. */
  drawPile: Card[];
  /** Top card is the last element. */
  discardPile: Card[];
  currentColor: Color;
  /** Seat index of the player whose turn it is. */
  turn: number;
  direction: 1 | -1;
  stack: number;
  stackMin: number;
  /** Set when a drawn wild must be played and its color (and Relay target) is awaited. */
  forcedCardId: string | null;
  /** The current player pressed Last card before playing their second-to-last card. */
  lastCardDeclared: string | null;
  pendingLastCards: PendingLastCard[];
  /** Most recent successful catch (null or absent before the first one). */
  lastCatch?: LastCatch | null;
  /** Most recent last-card declaration, for brief on-table feedback. */
  lastDeclare?: { playerId: string; at: number } | null;
  winnerId: string | null;
  /** Increments on every turn change; lets the server tie timers to one turn. */
  turnSeq: number;
  /** Total cards in this round, for consistency checks. */
  deckSize: number;
}

export type Action =
  | {
      type: "play";
      playerId: string;
      cardId: string;
      /** Required for wild cards. */
      color?: Color;
      /** Required for Relay outside a draw stack (unless it is the player's last card). */
      targetId?: string;
      /** Same as pressing Last card just before playing. */
      declareLastCard?: boolean;
    }
  /** Catch an opponent who reached one card without declaring, after their protected period. */
  | { type: "catchLastCard"; playerId: string; targetId: string }
  /** Takes the draw stack if there is one (ending the turn); otherwise draws exactly one card. */
  | { type: "draw"; playerId: string }
  | { type: "callLastCard"; playerId: string }
  /** Applies any Last card penalties whose grace period has passed. */
  | { type: "tick" };

export interface ActionContext {
  /** Secure on the server; seeded only in tests. Never stored in the state. */
  rng: Rng;
  now: number;
}

export type GameErrorCode =
  | "invalid_player_count"
  | "duplicate_player"
  | "unknown_player"
  | "round_over"
  | "not_your_turn"
  | "card_not_in_hand"
  | "illegal_card"
  | "must_play_drawn_card"
  | "color_required"
  | "target_required"
  | "invalid_target"
  | "cannot_call_last_card"
  | "catch_not_available"
  | "catch_too_early";

export class GameError extends Error {
  readonly code: GameErrorCode;
  constructor(code: GameErrorCode) {
    super(code);
    this.name = "GameError";
    this.code = code;
  }
}

export interface NewGameOptions {
  /** Seat order. */
  playerIds: string[];
  rng: Rng;
  /** Seat that takes the first turn. */
  startIndex?: number;
  /** Defaults to one deck for 2–6 players and two for 7–10. */
  deckCopies?: number;
}

export function createGame({ playerIds, rng, startIndex = 0, deckCopies }: NewGameOptions): GameState {
  if (playerIds.length < MIN_PLAYERS || playerIds.length > MAX_PLAYERS) {
    throw new GameError("invalid_player_count");
  }
  if (new Set(playerIds).size !== playerIds.length) throw new GameError("duplicate_player");

  const fullDeck = buildDeck(deckCopies ?? deckCopiesFor(playerIds.length));
  const deck = shuffle(fullDeck, rng);
  const players: PlayerState[] = playerIds.map((id) => ({ id, hand: [], eliminated: false }));

  for (let round = 0; round < HAND_SIZE; round++) {
    for (const player of players) player.hand.push(takeTop(deck));
  }

  // Flip until a number card comes up; set-aside cards go to the bottom.
  const setAside: Card[] = [];
  let start = takeTop(deck);
  while (start.kind !== "number") {
    setAside.push(start);
    start = takeTop(deck);
  }
  deck.unshift(...setAside);

  return {
    players,
    drawPile: deck,
    discardPile: [start],
    currentColor: start.color as Color,
    turn: ((startIndex % players.length) + players.length) % players.length,
    direction: 1,
    stack: 0,
    stackMin: 0,
    forcedCardId: null,
    lastCardDeclared: null,
    pendingLastCards: [],
    lastCatch: null,
    lastDeclare: null,
    winnerId: null,
    turnSeq: 0,
    deckSize: fullDeck.length,
  };
}

// ---------------------------------------------------------------------------
// Queries

export function topCard(state: GameState): Card {
  const card = state.discardPile[state.discardPile.length - 1];
  if (!card) throw new Error("Discard pile is empty");
  return card;
}

export function tableOf(state: GameState): TableState {
  return {
    stack: state.stack,
    stackMin: state.stackMin,
    currentColor: state.currentColor,
    topCard: topCard(state),
  };
}

export function currentPlayer(state: GameState): PlayerState {
  const player = state.players[state.turn];
  if (!player) throw new Error("Turn index out of range");
  return player;
}

export function activePlayers(state: GameState): PlayerState[] {
  return state.players.filter((p) => !p.eliminated);
}

/** Seat index `steps` active players away from `from`, in the direction of play. */
export function nextActiveIndex(state: GameState, from: number, steps = 1): number {
  const n = state.players.length;
  let index = from;
  let moved = 0;
  while (moved < steps) {
    index = (index + state.direction + n) % n;
    if (!state.players[index]!.eliminated) moved++;
  }
  return index;
}

export function countCards(state: GameState): number {
  return (
    state.drawPile.length +
    state.discardPile.length +
    state.players.reduce((sum, p) => sum + p.hand.length, 0)
  );
}

// ---------------------------------------------------------------------------
// Actions

/** Returns a new state; the input is never modified. Throws GameError on an illegal action. */
export function applyAction(state: GameState, action: Action, ctx: ActionContext): GameState {
  const s = cloneState(state);

  if (action.type === "tick") {
    applyTick(s, ctx);
    return s;
  }
  if (s.winnerId) throw new GameError("round_over");

  switch (action.type) {
    case "play":
      applyPlay(s, action, ctx);
      break;
    case "draw":
      applyDraw(s, requireTurn(s, action.playerId), ctx);
      break;
    case "callLastCard":
      applyCallLastCard(s, action.playerId, ctx.now);
      break;
    case "catchLastCard":
      applyCatch(s, action.playerId, action.targetId, ctx);
      break;
  }
  return s;
}

function applyPlay(s: GameState, action: Extract<Action, { type: "play" }>, ctx: ActionContext): void {
  const index = requireTurn(s, action.playerId);
  const player = s.players[index]!;
  const card = player.hand.find((c) => c.id === action.cardId);
  if (!card) throw new GameError("card_not_in_hand");
  if (s.forcedCardId !== null && s.forcedCardId !== card.id) throw new GameError("must_play_drawn_card");
  if (!canPlayCard(tableOf(s), card)) throw new GameError("illegal_card");
  if (isWild(card) && !isColor(action.color)) throw new GameError("color_required");

  let targetIndex: number | null = null;
  const relayExchanges = card.kind === "relay" && s.stack === 0 && player.hand.length > 1;
  if (relayExchanges) {
    if (action.targetId === undefined) throw new GameError("target_required");
    targetIndex = s.players.findIndex((p) => p.id === action.targetId);
    const target = s.players[targetIndex];
    if (!target || targetIndex === index || target.eliminated) throw new GameError("invalid_target");
  }

  s.forcedCardId = null;
  if (action.declareLastCard) s.lastCardDeclared = player.id;
  resolvePlay(s, index, card, action.color ?? null, targetIndex, ctx);
}

/** Plays a card that has already been validated. */
function resolvePlay(
  s: GameState,
  index: number,
  card: Card,
  chosenColor: Color | null,
  targetIndex: number | null,
  ctx: ActionContext,
): void {
  const player = s.players[index]!;
  player.hand = player.hand.filter((c) => c.id !== card.id);
  s.discardPile.push(card);
  s.currentColor = card.color ?? (chosenColor as Color);

  if (card.kind === "sweep") {
    const swept = player.hand.filter((c) => c.color === card.color);
    player.hand = player.hand.filter((c) => c.color !== card.color);
    // Swept cards go under the Sweep so it stays on top.
    s.discardPile.splice(s.discardPile.length - 1, 0, ...swept);
  }

  if (player.hand.length === 0) {
    s.winnerId = player.id;
    s.pendingLastCards = [];
    return;
  }

  if (card.kind === "relay" && targetIndex !== null) {
    const target = s.players[targetIndex]!;
    const mine = Math.floor(ctx.rng() * player.hand.length);
    const theirs = Math.floor(ctx.rng() * target.hand.length);
    const given = player.hand[mine]!;
    player.hand[mine] = target.hand[theirs]!;
    target.hand[theirs] = given;
  }

  noteLastCard(s, player, ctx.now);

  switch (card.kind) {
    case "skip":
      advanceTurn(s, 2);
      break;
    case "reverse":
      s.direction = s.direction === 1 ? -1 : 1;
      advanceTurn(s, activePlayers(s).length === 2 ? 2 : 1);
      break;
    case "draw2":
    case "draw4":
    case "surge6":
    case "avalanche10": {
      const value = drawValue(card);
      s.stack += value;
      s.stackMin = value;
      advanceTurn(s);
      break;
    }
    case "recoil4":
      s.stack += 4;
      s.stackMin = 4;
      s.direction = s.direction === 1 ? -1 : 1;
      advanceTurn(s);
      break;
    case "shield":
      s.stack = 0;
      s.stackMin = 0;
      advanceTurn(s);
      break;
    default:
      // number, sweep, wild, relay (a Relay on a stack passes it on unchanged)
      advanceTurn(s);
  }

  checkOverload(s, index, ctx);
}

function applyDraw(s: GameState, index: number, ctx: ActionContext): void {
  if (s.forcedCardId !== null) throw new GameError("must_play_drawn_card");
  const player = s.players[index]!;

  if (s.stack > 0) {
    giveCards(s, player, s.stack, ctx.rng);
    s.stack = 0;
    s.stackMin = 0;
    checkOverload(s, index, ctx);
    if (!s.winnerId && !player.eliminated) advanceTurn(s);
    return;
  }

  // One card per press. Nothing is ever played automatically.
  const card = drawOne(s, ctx.rng);
  if (!card) {
    // Draw pile and discard pile are both exhausted: pass so the round can't stall.
    advanceTurn(s);
    return;
  }
  player.hand.push(card);
  // Holding more than one card ends any Last card grace period.
  if (player.hand.length !== 1) s.pendingLastCards = s.pendingLastCards.filter((p) => p.playerId !== player.id);
  checkOverload(s, index, ctx);
  if (s.winnerId || player.eliminated) return;
  // A playable card must be played next (by the player, manually); otherwise the turn
  // stays with them and they may draw again.
  if (canPlayCard(tableOf(s), card)) s.forcedCardId = card.id;
}

function applyCallLastCard(s: GameState, playerId: string, now: number): void {
  const index = s.players.findIndex((p) => p.id === playerId);
  const player = s.players[index];
  if (!player || player.eliminated) throw new GameError("unknown_player");

  dropExpired(s, now);
  const pending = s.pendingLastCards.findIndex((p) => p.playerId === playerId);
  if (pending !== -1) {
    // Declared before anyone caught them: safe for the rest of this card.
    s.pendingLastCards.splice(pending, 1);
    s.lastDeclare = { playerId, at: now };
    return;
  }
  if (index === s.turn && player.hand.length === 2) {
    s.lastCardDeclared = playerId;
    return;
  }
  if (player.hand.length === 1) return; // already safe: a repeated tap does nothing
  throw new GameError("cannot_call_last_card");
}

/**
 * Catch an undeclared last card. The server applies actions one at a time, so of
 * several simultaneous catches (or a catch racing a declaration) only the first
 * succeeds; the rest find nothing to catch.
 */
function applyCatch(s: GameState, catcherId: string, targetId: string, ctx: ActionContext): void {
  const catcher = s.players.find((p) => p.id === catcherId);
  if (!catcher || catcher.eliminated) throw new GameError("unknown_player");
  if (catcherId === targetId) throw new GameError("invalid_target");
  dropExpired(s, ctx.now);
  const pending = s.pendingLastCards.find((p) => p.playerId === targetId);
  const target = s.players.find((p) => p.id === targetId);
  if (!pending || !target || target.eliminated || target.hand.length !== 1) {
    throw new GameError("catch_not_available");
  }
  if (ctx.now < pending.protectedUntil) throw new GameError("catch_too_early");

  s.pendingLastCards = s.pendingLastCards.filter((p) => p.playerId !== targetId);
  giveCards(s, target, LAST_CARD_PENALTY, ctx.rng);
  s.lastCatch = { catcherId, targetId, at: ctx.now };
  checkOverload(s, s.players.indexOf(target), ctx);
}

/** Ends catch windows that have run out. Missing a declaration costs nothing once it expires. */
function applyTick(s: GameState, ctx: ActionContext): void {
  if (s.winnerId) {
    s.pendingLastCards = [];
    return;
  }
  dropExpired(s, ctx.now);
}

function dropExpired(s: GameState, now: number): void {
  s.pendingLastCards = s.pendingLastCards.filter((p) => {
    const player = s.players.find((x) => x.id === p.playerId);
    // Entries saved by an older version have no expiresAt: drop them too.
    return typeof p.expiresAt === "number" && p.expiresAt > now && !!player && !player.eliminated && player.hand.length === 1;
  });
}

// ---------------------------------------------------------------------------
// Helpers

function requireTurn(s: GameState, playerId: string): number {
  const index = s.players.findIndex((p) => p.id === playerId);
  if (index === -1) throw new GameError("unknown_player");
  if (index !== s.turn) throw new GameError("not_your_turn");
  return index;
}

function advanceTurn(s: GameState, steps = 1): void {
  s.turn = nextActiveIndex(s, s.turn, steps);
  s.turnSeq++;
  s.forcedCardId = null;
  s.lastCardDeclared = null;
}

/** After a play: start the grace period if the player is down to one undeclared card. */
function noteLastCard(s: GameState, player: PlayerState, now: number): void {
  s.pendingLastCards = s.pendingLastCards.filter((p) => p.playerId !== player.id);
  if (player.hand.length === 1 && s.lastCardDeclared === player.id) {
    // An advance declaration (made holding two cards) takes effect now.
    s.lastDeclare = { playerId: player.id, at: now };
  } else if (player.hand.length === 1) {
    s.pendingLastCards.push({
      playerId: player.id,
      protectedUntil: now + LAST_CARD_PROTECT_MS,
      expiresAt: now + LAST_CARD_PROTECT_MS + LAST_CARD_CATCH_MS,
    });
  }
}

function checkOverload(s: GameState, index: number, ctx: ActionContext): void {
  const player = s.players[index]!;
  if (player.eliminated || player.hand.length < OVERLOAD_THRESHOLD) return;

  player.eliminated = true;
  s.drawPile = shuffle([...s.drawPile, ...player.hand], ctx.rng);
  player.hand = [];
  s.pendingLastCards = s.pendingLastCards.filter((p) => p.playerId !== player.id);

  const remaining = activePlayers(s);
  if (remaining.length <= 1) {
    s.winnerId = remaining[0]?.id ?? null;
    s.pendingLastCards = [];
    return;
  }
  if (s.turn === index) advanceTurn(s);
}

function giveCards(s: GameState, player: PlayerState, count: number, rng: Rng): void {
  for (let i = 0; i < count; i++) {
    const card = drawOne(s, rng);
    if (!card) return;
    player.hand.push(card);
  }
  // Holding more than one card ends any Last card grace period.
  if (player.hand.length !== 1) {
    s.pendingLastCards = s.pendingLastCards.filter((p) => p.playerId !== player.id);
  }
}

/** Draws the top card, reshuffling the discard pile (except its top card) when empty. */
function drawOne(s: GameState, rng: Rng): Card | null {
  if (s.drawPile.length === 0 && s.discardPile.length > 1) {
    const top = s.discardPile.pop()!;
    s.drawPile = shuffle(s.discardPile, rng);
    s.discardPile = [top];
  }
  return s.drawPile.pop() ?? null;
}

function takeTop(pile: Card[]): Card {
  const card = pile.pop();
  if (!card) throw new Error("Deck ran out while setting up the round");
  return card;
}

function cloneState(state: GameState): GameState {
  return JSON.parse(JSON.stringify(state)) as GameState;
}
