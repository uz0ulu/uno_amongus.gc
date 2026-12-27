import { type Avatar, DEFAULT_AVATAR, DEFAULT_TURN_TIMER, type TurnTimerSeconds, normalizeTurnTimer, sanitizeAvatar } from "@gc/shared";

/** Saved on this phone: the player's profile and the seat they can resume. */
const PROFILE_KEY = "gc.profile";
const SEAT_KEY = "gc.seat";

export interface Profile {
  name: string;
  avatar: Avatar;
}

export interface SavedSeat {
  code: string;
  token: string;
}

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private browsing in older Safari: carry on without saving.
  }
}

export function loadProfile(): Profile {
  const saved = read<Partial<Profile>>(PROFILE_KEY);
  return {
    name: typeof saved?.name === "string" ? saved.name : "",
    avatar: saved?.avatar ? sanitizeAvatar(saved.avatar) : DEFAULT_AVATAR,
  };
}

export function saveProfile(profile: Profile): void {
  write(PROFILE_KEY, profile);
}

export function loadSeat(): SavedSeat | null {
  const seat = read<SavedSeat>(SEAT_KEY);
  return seat && typeof seat.code === "string" && typeof seat.token === "string" ? seat : null;
}

export function saveSeat(seat: SavedSeat | null): void {
  write(SEAT_KEY, seat);
}

const PRACTICE_KEY = "gc.practice";

export interface PracticeOptions {
  bots: number;
  botDifficulty: "easy" | "hard";
  turnTimer: TurnTimerSeconds;
}

export const DEFAULT_PRACTICE: PracticeOptions = { bots: 3, botDifficulty: "easy", turnTimer: DEFAULT_TURN_TIMER };

export function loadPractice(): PracticeOptions {
  const saved = read<Partial<PracticeOptions>>(PRACTICE_KEY) ?? {};
  const bots = typeof saved.bots === "number" && saved.bots >= 1 && saved.bots <= 9 ? Math.round(saved.bots) : DEFAULT_PRACTICE.bots;
  const botDifficulty = saved.botDifficulty === "hard" ? "hard" : "easy";
  // A preference saved before 1.1 (30 or 60 seconds) becomes the closest timer still offered.
  const turnTimer = normalizeTurnTimer(saved.turnTimer);
  return { bots, botDifficulty, turnTimer };
}

export function savePractice(options: PracticeOptions): void {
  write(PRACTICE_KEY, options);
}
