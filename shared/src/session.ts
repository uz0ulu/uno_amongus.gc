/**
 * A room's game across rounds: seats, settings, session wins, turn timer and
 * the autopilot that plays for bots, timed-out players and disconnected ones.
 * Pure and JSON-serializable like the engine, so the server can persist it to
 * SQLite and drive it with a single timer (see nextWakeAt).
 */
import { BOT_PROFILES, type Difficulty, between, chooseBotAction } from "./bot.js";
import { type Action, type ActionContext, GameError, type GameState, applyAction, createGame } from "./engine.js";
import { MAX_PLAYERS, MIN_PLAYERS } from "./rules.js";
import { type PlayerView, spectatorView, viewFor } from "./view.js";

export const TURN_TIMER_CHOICES = [0, 7, 10, 15] as const;
export type TurnTimerSeconds = (typeof TURN_TIMER_CHOICES)[number];
/** New rooms and Play with Bots start with a 10-second turn timer. */
export const DEFAULT_TURN_TIMER: TurnTimerSeconds = 10;

/**
 * A turn timer read back from storage. Older versions offered 30 and 60 seconds: those
 * (and any other number no longer offered) become the closest choice still offered, so a
 * saved room or preference never fails to load. Anything that isn't a number is the default.
 * New settings are still validated strictly (updateSettings, Play with Bots).
 */
export function normalizeTurnTimer(value: unknown): TurnTimerSeconds {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_TURN_TIMER;
  if ((TURN_TIMER_CHOICES as readonly number[]).includes(value)) return value as TurnTimerSeconds;
  if (value <= 0) return 0;
  const timed = TURN_TIMER_CHOICES.filter((t) => t > 0);
  return timed.reduce((best, t) => (Math.abs(t - value) < Math.abs(best - value) ? t : best));
}

/** Pause before a bot (or the autopilot for a disconnected player) moves, so people can follow. */
export const AUTOPILOT_DELAY_MS = 900;

export interface Seat {
  id: string;
  name: string;
  isBot: boolean;
  /** Bots only; humans on autopilot use the room's setting. */
  difficulty: Difficulty | null;
  connected: boolean;
  wins: number;
}

export interface SessionSettings {
  /** 0 = off. */
  turnTimer: TurnTimerSeconds;
  /** Used for new bots and for the autopilot covering a human. */
  botDifficulty: Difficulty;
}

export interface Session {
  /** Seat order for the current/next round. */
  seats: Seat[];
  /** Joined during a round; seated when the next one starts. */
  waiting: Seat[];
  settings: SessionSettings;
  /** Number of rounds started. */
  round: number;
  game: GameState | null;
  turnStartedAt: number;
  lastActionAt: number;
  lastWinnerId: string | null;
  /** Thinking time before the current bot moves (absent in older saves: AUTOPILOT_DELAY_MS). */
  nextMoveDelayMs?: number;
  /** Bots' scheduled last-card declarations and catches (absent in older saves). */
  reactions?: Reaction[];
}

/** A bot's planned reaction to someone reaching one card. Runs as a normal action when due. */
export interface Reaction {
  kind: "declare" | "catch";
  botId: string;
  targetId: string;
  at: number;
}

export type SessionErrorCode =
  | "room_full"
  | "duplicate_player"
  | "unknown_player"
  | "round_in_progress"
  | "not_enough_players"
  | "no_round"
  | "invalid_setting";

export class SessionError extends Error {
  readonly code: SessionErrorCode;
  constructor(code: SessionErrorCode) {
    super(code);
    this.name = "SessionError";
    this.code = code;
  }
}

export interface NewSeat {
  id: string;
  name: string;
  isBot?: boolean;
  difficulty?: Difficulty;
}

export function createSession(settings: Partial<SessionSettings> = {}): Session {
  return {
    seats: [],
    waiting: [],
    settings: { turnTimer: 0, botDifficulty: "easy", ...settings },
    round: 0,
    game: null,
    turnStartedAt: 0,
    lastActionAt: 0,
    lastWinnerId: null,
  };
}

export function roundInProgress(session: Session): boolean {
  return session.game !== null && session.game.winnerId === null;
}

export function findSeat(session: Session, id: string): Seat | undefined {
  return session.seats.find((s) => s.id === id) ?? session.waiting.find((s) => s.id === id);
}

// ---------------------------------------------------------------------------
// Lobby

export function addPlayer(session: Session, newSeat: NewSeat): Session {
  const s = clone(session);
  if (findSeat(s, newSeat.id)) throw new SessionError("duplicate_player");
  if (s.seats.length + s.waiting.length >= MAX_PLAYERS) throw new SessionError("room_full");
  const isBot = newSeat.isBot ?? false;
  const seat: Seat = {
    id: newSeat.id,
    name: newSeat.name,
    isBot,
    difficulty: isBot ? (newSeat.difficulty ?? s.settings.botDifficulty) : null,
    connected: true,
    wins: 0,
  };
  (roundInProgress(s) ? s.waiting : s.seats).push(seat);
  return s;
}

/** Leaves the room between rounds. During a round the seat stays, on autopilot. */
export function removePlayer(session: Session, id: string, now: number): Session {
  const s = clone(session);
  if (!findSeat(s, id)) throw new SessionError("unknown_player");
  s.waiting = s.waiting.filter((seat) => seat.id !== id);
  if (roundInProgress(s) && s.game!.players.some((p) => p.id === id)) {
    return setConnectedIn(s, id, false, now);
  }
  s.seats = s.seats.filter((seat) => seat.id !== id);
  return s;
}

/**
 * A player left for good during a round: a bot (at the room's difficulty) takes over their
 * seat and hand so everyone else can keep playing.
 */
export function handOverToBot(session: Session, id: string, now: number): Session {
  const s = clone(session);
  const seat = findSeat(s, id);
  if (!seat) throw new SessionError("unknown_player");
  seat.isBot = true;
  seat.difficulty = s.settings.botDifficulty;
  seat.connected = true;
  s.lastActionAt = now;
  return s;
}

export function setConnected(session: Session, id: string, connected: boolean, now: number): Session {
  const s = clone(session);
  if (!findSeat(s, id)) throw new SessionError("unknown_player");
  return setConnectedIn(s, id, connected, now);
}

function setConnectedIn(s: Session, id: string, connected: boolean, now: number): Session {
  const seat = findSeat(s, id)!;
  if (seat.connected !== connected) {
    seat.connected = connected;
    // The autopilot delay counts from the disconnect, not from the last move.
    if (!connected) s.lastActionAt = now;
  }
  return s;
}

export function updateSettings(session: Session, changes: Partial<SessionSettings>): Session {
  if (changes.turnTimer !== undefined && !TURN_TIMER_CHOICES.includes(changes.turnTimer)) {
    throw new SessionError("invalid_setting");
  }
  if (changes.botDifficulty !== undefined && !["easy", "hard"].includes(changes.botDifficulty)) {
    throw new SessionError("invalid_setting");
  }
  const s = clone(session);
  s.settings = { ...s.settings, ...changes };
  // Changing the room's bot difficulty applies to bots already seated, as in the lobby design.
  if (changes.botDifficulty !== undefined) {
    for (const seat of [...s.seats, ...s.waiting]) if (seat.isBot) seat.difficulty = changes.botDifficulty;
  }
  return s;
}

// ---------------------------------------------------------------------------
// Rounds

export function startRound(session: Session, ctx: ActionContext): Session {
  if (roundInProgress(session)) throw new SessionError("round_in_progress");
  const s = clone(session);
  s.seats.push(...s.waiting);
  s.waiting = [];
  if (s.seats.length < MIN_PLAYERS) throw new SessionError("not_enough_players");

  s.game = createGame({
    playerIds: s.seats.map((seat) => seat.id),
    rng: ctx.rng,
    startIndex: s.round % s.seats.length,
  });
  s.round++;
  s.turnStartedAt = ctx.now;
  s.lastActionAt = ctx.now;
  return s;
}

/** Applies a player's (or the autopilot's) action and keeps timers and wins up to date. */
export function act(session: Session, action: Action, ctx: ActionContext): Session {
  if (!session.game) throw new SessionError("no_round");
  const s = clone(session);
  const before = s.game!;
  const game = applyAction(before, action, ctx);

  // Only moves reset the thinking clock; declarations and catches don't hold up the turn.
  if (action.type === "play" || action.type === "draw") s.lastActionAt = ctx.now;
  if (game.turnSeq !== before.turnSeq) {
    s.turnStartedAt = ctx.now;
    s.lastActionAt = ctx.now;
  }
  if (before.winnerId === null && game.winnerId !== null) {
    const winner = s.seats.find((seat) => seat.id === game.winnerId);
    if (winner) winner.wins++;
    s.lastWinnerId = game.winnerId;
  }
  s.game = game;
  s.reactions = planReactions(s, before, game, ctx);
  if (action.type === "play" || action.type === "draw") {
    const seat = s.seats.find((x) => x.id === game.players[game.turn]!.id);
    s.nextMoveDelayMs = seat?.isBot ? between(BOT_PROFILES[seat.difficulty ?? "easy"].turnDelay, ctx.rng) : AUTOPILOT_DELAY_MS;
  }
  return s;
}

/**
 * When someone newly reaches one undeclared card, decide (from public information only)
 * whether and when each bot reacts: the owner may declare, other bots may try to catch.
 * Humans and bots share the same windows; a bot's catch is refused during the protected
 * period exactly like a human's.
 */
function planReactions(s: Session, before: GameState, after: GameState, ctx: ActionContext): Reaction[] {
  if (after.winnerId !== null) return [];
  const live = (s.reactions ?? []).filter((r) => after.pendingLastCards.some((p) => p.playerId === r.targetId));
  const fresh = after.pendingLastCards.filter(
    (p) => !before.pendingLastCards.some((q) => q.playerId === p.playerId && q.since === p.since),
  );
  for (const pending of fresh) {
    const startedAt = typeof pending.since === "number" ? pending.since : ctx.now;
    const owner = s.seats.find((x) => x.id === pending.playerId);
    if (owner?.isBot) {
      const profile = BOT_PROFILES[owner.difficulty ?? "easy"];
      if (ctx.rng() < profile.declare) {
        live.push({ kind: "declare", botId: owner.id, targetId: owner.id, at: startedAt + between(profile.declareDelay, ctx.rng) });
      }
    }
    for (const player of after.players) {
      if (player.id === pending.playerId || player.eliminated) continue;
      const seat = s.seats.find((x) => x.id === player.id);
      if (!seat?.isBot) continue;
      const profile = BOT_PROFILES[seat.difficulty ?? "easy"];
      if (ctx.rng() < profile.catchChance) {
        live.push({ kind: "catch", botId: seat.id, targetId: pending.playerId, at: startedAt + between(profile.catchDelay, ctx.rng) });
      }
    }
  }
  return live.sort((a, b) => a.at - b.at);
}

// ---------------------------------------------------------------------------
// Timers and autopilot

/** When the current human's turn timer runs out; null if the timer is off or no round is running. */
export function turnDeadline(session: Session): number | null {
  if (!roundInProgress(session) || session.settings.turnTimer === 0) return null;
  return session.turnStartedAt + session.settings.turnTimer * 1000;
}

/** When the autopilot should play the current turn; null if it should wait for the player. */
export function autopilotDueAt(session: Session): number | null {
  if (!roundInProgress(session)) return null;
  const game = session.game!;
  const seat = session.seats.find((x) => x.id === game.players[game.turn]!.id);
  if (seat?.isBot) return session.lastActionAt + (session.nextMoveDelayMs ?? AUTOPILOT_DELAY_MS);
  if (!seat || !seat.connected) return session.lastActionAt + AUTOPILOT_DELAY_MS;
  // A timed-out turn may need several single-card draws: pace them like a bot's moves.
  const deadline = turnDeadline(session);
  return deadline === null ? null : Math.max(deadline, session.lastActionAt + AUTOPILOT_DELAY_MS);
}

/** The next time tick() has something to do: a bot reaction or an autopilot move. */
export function nextWakeAt(session: Session): number | null {
  if (!roundInProgress(session)) return null;
  const times = (session.reactions ?? []).map((r) => r.at);
  const due = autopilotDueAt(session);
  if (due !== null) times.push(due);
  return times.length ? Math.min(...times) : null;
}

/** Runs due bot reactions, then plays one autopilot move if due. Never penalizes anyone by itself. */
export function tick(session: Session, ctx: ActionContext): Session {
  if (!roundInProgress(session)) return session;
  let s = session;
  const dueReactions = (s.reactions ?? []).filter((r) => r.at <= ctx.now);
  if (dueReactions.length > 0) {
    s = { ...s, reactions: (s.reactions ?? []).filter((r) => r.at > ctx.now) };
    for (const r of dueReactions) {
      if (!roundInProgress(s)) break;
      const action: Action =
        r.kind === "declare"
          ? { type: "callLastCard", playerId: r.botId }
          : { type: "catchLastCard", playerId: r.botId, targetId: r.targetId };
      try {
        s = act(s, action, ctx);
      } catch (err) {
        // Someone declared or caught first, or the window closed: nothing to do.
        if (!(err instanceof GameError)) throw err;
      }
    }
  }

  const due = autopilotDueAt(s);
  if (due === null || due > ctx.now || !roundInProgress(s)) return s;

  const game = s.game!;
  const playerId = game.players[game.turn]!.id;
  const seat = s.seats.find((x) => x.id === playerId);
  const difficulty = seat?.isBot ? (seat.difficulty ?? "easy") : s.settings.botDifficulty;
  const action = chooseBotAction(viewFor(game, playerId), difficulty, ctx.rng);
  return action ? act(s, action, ctx) : s;
}

// ---------------------------------------------------------------------------
// What clients see

export interface SeatSummary {
  id: string;
  name: string;
  isBot: boolean;
  difficulty: Difficulty | null;
  connected: boolean;
  wins: number;
}

export interface SessionView {
  you: string;
  seats: SeatSummary[];
  waiting: SeatSummary[];
  settings: SessionSettings;
  round: number;
  turnDeadline: number | null;
  lastWinnerId: string | null;
  /** Your hand and the public table; null before the first round. No hand if you are waiting. */
  game: PlayerView | null;
}

/** The only session data sent to a client. Never includes other hands or the draw pile. */
export function sessionViewFor(session: Session, playerId: string): SessionView {
  const summary = (seat: Seat): SeatSummary => ({ ...seat });
  const game = session.game;
  const seated = game?.players.some((p) => p.id === playerId) ?? false;
  return {
    you: playerId,
    seats: session.seats.map(summary),
    waiting: session.waiting.map(summary),
    settings: { ...session.settings },
    round: session.round,
    turnDeadline: turnDeadline(session),
    lastWinnerId: session.lastWinnerId,
    game: game === null ? null : seated ? viewFor(game, playerId) : spectatorView(game),
  };
}

/** Session wins, most first; ties keep seat order. */
export function standings(session: Session): SeatSummary[] {
  return [...session.seats].sort((a, b) => b.wins - a.wins).map((seat) => ({ ...seat }));
}

function clone(session: Session): Session {
  return JSON.parse(JSON.stringify(session)) as Session;
}
