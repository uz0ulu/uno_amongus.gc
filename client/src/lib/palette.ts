import type { Avatar, Color } from "@gc/shared";

export const CARD_COLORS: Record<Color, string> = {
  red: "#a1263a",
  blue: "#2777d3",
  green: "#18a07a",
  yellow: "#e9a92f",
};

export const COLOR_LABELS: Record<Color, string> = {
  red: "Red",
  blue: "Blue",
  green: "Green",
  yellow: "Yellow",
};

type Swatches<K extends keyof Avatar> = Record<Extract<Avatar[K], string>, string>;

export const BACKGROUNDS: Swatches<"background"> = {
  rose: "#e8a3a8",
  sky: "#b5c8f7",
  mint: "#95d5c6",
  gold: "#f2cf7c",
  lilac: "#b9a3e3",
  slate: "#8aa0b8",
  peach: "#f4bb98",
  pink: "#f0c3dc",
  lime: "#aedd7c",
  cyan: "#5bc8d8",
  violet: "#9e82cc",
  charcoal: "#3a4456",
};

export const SKIN_TONES: Swatches<"skinTone"> = {
  porcelain: "#f6d2b4",
  sand: "#e9b48b",
  honey: "#dfa580",
  caramel: "#b87d5b",
  bronze: "#8f5634",
  espresso: "#6b4430",
  mist: "#cfd4d3",
  orchid: "#df8fb5",
  periwinkle: "#87a3ef",
  fern: "#8fcb73",
  sunny: "#f4cd5f",
  coral: "#ef8a62",
};

export const HAIR_COLORS: Swatches<"hairColor"> = {
  black: "#2e2526",
  brown: "#533730",
  auburn: "#8a533e",
  blonde: "#d2a764",
  rose: "#d65a6c",
  silver: "#d4d8ea",
};

export const OUTFIT_COLORS: Swatches<"outfitColor"> = {
  slate: "#3d5a70",
  berry: "#a8414f",
  teal: "#368c78",
  amber: "#c08a3e",
  indigo: "#7473ae",
  blush: "#d5bfc2",
};

function mix(hex: string, target: number, amount: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const channel = (shift: number) => {
    const c = (n >> shift) & 0xff;
    return Math.round(c + (target - c) * amount);
  };
  return `#${[16, 8, 0].map((s) => channel(s).toString(16).padStart(2, "0")).join("")}`;
}

/** The "Adjust shade" slider: 0.5 is the tone as chosen, lower is lighter, higher is deeper. */
export function shadedSkin(avatar: Avatar): string {
  const base = SKIN_TONES[avatar.skinTone];
  const t = avatar.shade - 0.5;
  return t < 0 ? mix(base, 255, -t * 0.9) : mix(base, 0, t * 0.8);
}

/** A darker version of a color, for outlines and shadows. */
export function darker(hex: string, amount = 0.25): string {
  return mix(hex, 0, amount);
}
