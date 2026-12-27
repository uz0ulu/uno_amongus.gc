export const COLORS = ["red", "blue", "green", "yellow"] as const;
export type Color = (typeof COLORS)[number];

export type ColoredKind = "number" | "skip" | "reverse" | "draw2" | "draw4" | "shield" | "sweep";
export type WildKind = "wild" | "recoil4" | "surge6" | "avalanche10" | "relay";
export type CardKind = ColoredKind | WildKind;

export interface Card {
  id: string;
  kind: CardKind;
  /** null for wild cards; the player picks the color when playing one. */
  color: Color | null;
  /** 0–9 for number cards, null otherwise. */
  number: number | null;
}

/** Cards per color in one deck (numbers 1–9 are listed separately). */
export const COLORED_COUNTS: Readonly<Record<Exclude<ColoredKind, "number">, number>> = {
  skip: 2,
  reverse: 2,
  draw2: 2,
  draw4: 1,
  shield: 1,
  sweep: 1,
};
export const ZERO_PER_COLOR = 1;
export const ONE_TO_NINE_PER_COLOR = 2;

export const WILD_COUNTS: Readonly<Record<WildKind, number>> = {
  wild: 4,
  recoil4: 4,
  surge6: 3,
  avalanche10: 2,
  relay: 4,
};

/** 4 × (1 + 9×2 + 2+2+2+1+1+1) + (4+4+3+2+4) = 129 */
export const DECK_SIZE = 129;

const DRAW_VALUES: Partial<Record<CardKind, number>> = {
  draw2: 2,
  draw4: 4,
  recoil4: 4,
  surge6: 6,
  avalanche10: 10,
};

/** How many cards this card adds to a draw stack (0 for non-draw cards). */
export function drawValue(card: Pick<Card, "kind">): number {
  return DRAW_VALUES[card.kind] ?? 0;
}

export function isWild(card: Pick<Card, "color">): boolean {
  return card.color === null;
}

export function isColor(value: unknown): value is Color {
  return typeof value === "string" && (COLORS as readonly string[]).includes(value);
}

/** One deck for 2–6 players, two combined decks for 7–10. */
export function deckCopiesFor(playerCount: number): number {
  return playerCount >= 7 ? 2 : 1;
}

/** Builds the unshuffled deck. Card ids are unique across all copies. */
export function buildDeck(copies = 1): Card[] {
  const cards: Card[] = [];
  let next = 0;
  const add = (kind: CardKind, color: Color | null, number: number | null = null) => {
    cards.push({ id: `c${next++}`, kind, color, number });
  };

  for (let copy = 0; copy < copies; copy++) {
    for (const color of COLORS) {
      for (let i = 0; i < ZERO_PER_COLOR; i++) add("number", color, 0);
      for (let n = 1; n <= 9; n++) {
        for (let i = 0; i < ONE_TO_NINE_PER_COLOR; i++) add("number", color, n);
      }
      for (const [kind, count] of Object.entries(COLORED_COUNTS) as [ColoredKind, number][]) {
        for (let i = 0; i < count; i++) add(kind, color);
      }
    }
    for (const [kind, count] of Object.entries(WILD_COUNTS) as [WildKind, number][]) {
      for (let i = 0; i < count; i++) add(kind, null);
    }
  }
  return cards;
}
