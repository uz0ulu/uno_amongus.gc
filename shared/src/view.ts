import type { Card } from "./cards.js";
import { type GameState, type LastCatch, type PendingLastCard, tableOf } from "./engine.js";
import type { TableState } from "./rules.js";

export interface SeatView {
  id: string;
  cardCount: number;
  eliminated: boolean;
}

/**
 * Everything one player is allowed to know. Sent to that player's client and
 * the only input bots receive, so hidden cards cannot leak to either.
 */
export interface PlayerView extends TableState {
  you: string;
  hand: Card[];
  /** All seats in seat order, including yours. */
  seats: SeatView[];
  turnPlayerId: string;
  direction: 1 | -1;
  drawPileCount: number;
  /** Your drawn wild that must be played now; null otherwise or if it is not your card. */
  forcedCardId: string | null;
  /** You pressed Last card this turn. */
  lastCardDeclared: boolean;
  pendingLastCards: PendingLastCard[];
  lastCatch: LastCatch | null;
  lastDeclare: { playerId: string; at: number } | null;
  winnerId: string | null;
  turnSeq: number;
}

export function viewFor(state: GameState, playerId: string): PlayerView {
  const me = state.players.find((p) => p.id === playerId);
  if (!me) throw new Error(`Unknown player ${playerId}`);
  return buildView(state, playerId, me.hand);
}

/** The table as seen by someone without a seat this round (e.g. a late arrival). */
export function spectatorView(state: GameState): PlayerView {
  return buildView(state, "", []);
}

function buildView(state: GameState, playerId: string, hand: Card[]): PlayerView {
  const isMyTurn = playerId !== "" && state.players[state.turn]?.id === playerId;
  const table = tableOf(state);

  return {
    you: playerId,
    hand: hand.map((c) => ({ ...c })),
    seats: state.players.map((p) => ({ id: p.id, cardCount: p.hand.length, eliminated: p.eliminated })),
    turnPlayerId: state.players[state.turn]!.id,
    direction: state.direction,
    drawPileCount: state.drawPile.length,
    stack: table.stack,
    stackMin: table.stackMin,
    currentColor: table.currentColor,
    topCard: { ...table.topCard },
    forcedCardId: isMyTurn ? state.forcedCardId : null,
    lastCardDeclared: isMyTurn && state.lastCardDeclared === playerId,
    pendingLastCards: state.pendingLastCards.map((p) => ({ ...p })),
    lastCatch: state.lastCatch ? { ...state.lastCatch } : null,
    lastDeclare: state.lastDeclare ? { ...state.lastDeclare } : null,
    winnerId: state.winnerId,
    turnSeq: state.turnSeq,
  };
}

/** Seat index `steps` active players after `fromId`, in the direction of play. */
export function nextSeatInView(view: PlayerView, fromId: string, steps = 1): SeatView {
  const n = view.seats.length;
  let index = view.seats.findIndex((s) => s.id === fromId);
  let moved = 0;
  while (moved < steps) {
    index = (index + view.direction + n) % n;
    if (!view.seats[index]!.eliminated) moved++;
  }
  return view.seats[index]!;
}
