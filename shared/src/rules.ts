import { type Card, type Color, drawValue } from "./cards.js";

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 10;
export const HAND_SIZE = 7;
/** A player holding this many cards or more is eliminated for the round. */
export const OVERLOAD_THRESHOLD = 20;
/** A player with no playable card draws up to this many, stopping at the first playable one. */
/** Time after dropping to one card in which "Last card" can still be pressed. */
/** After reaching one card: only that player may declare during this protected period. */
export const LAST_CARD_PROTECT_MS = 1500;
/** Then other active players may catch an undeclared last card for this long. */
export const LAST_CARD_CATCH_MS = 3000;
export const LAST_CARD_PENALTY = 2;

/** The public facts that decide whether a card can be played. */
export interface TableState {
  /** Cards the current player must take unless they stack, Shield or Relay. */
  stack: number;
  /** The draw value of the last draw card added; stacking needs equal or higher. */
  stackMin: number;
  currentColor: Color;
  topCard: Card;
}

export function canPlayCard(table: TableState, card: Card): boolean {
  if (table.stack > 0) {
    if (card.kind === "shield" || card.kind === "relay") return true;
    const value = drawValue(card);
    return value > 0 && value >= table.stackMin;
  }
  if (card.color === null) return true;
  if (card.color === table.currentColor) return true;
  const top = table.topCard;
  if (card.kind === "number") return top.kind === "number" && top.number === card.number;
  return card.kind === top.kind;
}
