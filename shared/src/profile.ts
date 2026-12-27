/**
 * Player names, avatars and chat text. The client keeps the avatar in
 * localStorage; the server re-validates anything it receives with these.
 */
import type { Rng } from "./rng.js";

export const AVATAR_OPTIONS = {
  background: [
    "rose", "sky", "mint", "gold", "lilac", "slate",
    "peach", "pink", "lime", "cyan", "violet", "charcoal",
  ],
  faceShape: ["round", "oval", "square", "heart"],
  skinTone: [
    "porcelain", "sand", "honey", "caramel", "bronze", "espresso",
    "mist", "orchid", "periwinkle", "fern", "sunny", "coral",
  ],
  hairStyle: ["sweep", "curly", "long", "buzz", "bun", "short"],
  hairColor: ["black", "brown", "auburn", "blonde", "rose", "silver"],
  expression: ["happy", "neutral", "surprised", "wink", "laughing", "serious"],
  outfit: ["tee", "collared", "hoodie", "jacket", "tank", "sweater"],
  outfitColor: ["slate", "berry", "teal", "amber", "indigo", "blush"],
  extra: ["none", "round", "shades", "square", "cap", "beanie"],
} as const;

type Options = typeof AVATAR_OPTIONS;
type Choice<K extends keyof Options> = Options[K][number];

export interface Avatar {
  background: Choice<"background">;
  faceShape: Choice<"faceShape">;
  skinTone: Choice<"skinTone">;
  /** "Adjust shade" slider: 0 = light, 1 = deep. */
  shade: number;
  hairStyle: Choice<"hairStyle">;
  hairColor: Choice<"hairColor">;
  expression: Choice<"expression">;
  outfit: Choice<"outfit">;
  outfitColor: Choice<"outfitColor">;
  extra: Choice<"extra">;
}

type ChoiceKey = Exclude<keyof Avatar, "shade">;
const CHOICE_KEYS = Object.keys(AVATAR_OPTIONS) as ChoiceKey[];

export const DEFAULT_AVATAR: Avatar = {
  background: "mint",
  faceShape: "round",
  skinTone: "caramel",
  shade: 0.45,
  hairStyle: "sweep",
  hairColor: "brown",
  expression: "happy",
  outfit: "tee",
  outfitColor: "slate",
  extra: "round",
};

/** Keeps valid fields and falls back to the default for anything else. */
export function sanitizeAvatar(input: unknown): Avatar {
  const raw = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...DEFAULT_AVATAR };
  for (const key of CHOICE_KEYS) {
    const value = raw[key];
    if ((AVATAR_OPTIONS[key] as readonly unknown[]).includes(value)) out[key] = value;
  }
  const shade = raw.shade;
  if (typeof shade === "number" && Number.isFinite(shade)) out.shade = Math.min(1, Math.max(0, shade));
  return out as unknown as Avatar;
}

export function randomAvatar(rng: Rng): Avatar {
  const out: Record<string, unknown> = { shade: Math.round(rng() * 100) / 100 };
  for (const key of CHOICE_KEYS) {
    const options = AVATAR_OPTIONS[key] as readonly string[];
    out[key] = options[Math.floor(rng() * options.length)];
  }
  // Bots don't wear sunglasses half the time; keep them recognisable.
  if (rng() < 0.5) out.extra = "none";
  return out as unknown as Avatar;
}

export const NAME_MAX_LENGTH = 16;
export const CHAT_MAX_LENGTH = 200;

/** Collapses whitespace, strips control characters; null if nothing is left. */
function cleanText(input: unknown, max: number): string | null {
  if (typeof input !== "string") return null;
  // Collapse whitespace (including newlines) before stripping the remaining control characters.
  const text = Array.from(input.replace(/\s+/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim())
    .slice(0, max)
    .join("")
    .trim();
  return text.length > 0 ? text : null;
}

export function sanitizeName(input: unknown): string | null {
  return cleanText(input, NAME_MAX_LENGTH);
}

export function sanitizeChat(input: unknown): string | null {
  return cleanText(input, CHAT_MAX_LENGTH);
}
