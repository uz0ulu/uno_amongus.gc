import { randomBytes } from "node:crypto";
import {
  type Action,
  type Avatar,
  DEFAULT_AVATAR,
  type Difficulty,
  MAX_PLAYERS,
  TURN_TIMER_CHOICES,
  type TurnTimerSeconds,
  type MemberView,
  type Rng,
  type RoomView,
  type Session,
  type SessionSettings,
  SessionError,
  type SessionView,
  addPlayer,
  act,
  createSession,
  DEFAULT_TURN_TIMER,
  normalizeTurnTimer,
  generateRoomCode,
  isColor,
  nextWakeAt,
  normalizeRoomCode,
  randomAvatar,
  handOverToBot,
  removePlayer,
  roundInProgress,
  sanitizeAvatar,
  sanitizeChat,
  sanitizeName,
  sessionViewFor,
  setConnected,
  startRound,
  tick,
  updateSettings,
} from "@gc/shared";
import type { ChatMessage, Store, StoredMember } from "./db.js";

/** Brief drops (a phone locking, Safari backgrounding a tab) don't hand the turn to a bot. */
export const DISCONNECT_GRACE_MS = 5000;
/** After a server restart, players get this long to reconnect before the autopilot covers them. */
export const RESTART_GRACE_MS = 15_000;
export const CHAT_HISTORY_LIMIT = 50;
export const CHAT_RATE_LIMIT = { count: 5, windowMs: 5000 };
export const IDLE_ROOM_MS = 24 * 60 * 60 * 1000;

export type RoomErrorCode =
  | "room_not_found"
  | "invalid_session"
  | "not_in_room"
  | "invalid_name"
  | "not_member"
  | "not_host"
  | "bot_not_found"
  | "invalid_action"
  | "invalid_message"
  | "chat_rate_limited";

export class RoomError extends Error {
  readonly code: RoomErrorCode;
  constructor(code: RoomErrorCode) {
    super(code);
    this.name = "RoomError";
    this.code = code;
  }
}

export type { MemberView, RoomView };

export interface Joined {
  code: string;
  playerId: string;
  /** Secret; the client keeps it to resume its seat. Only its hash is stored. */
  token: string;
}

interface Room {
  code: string;
  hostId: string;
  session: Session;
  members: Map<string, StoredMember>;
  createdAt: number;
}

export interface ManagerOptions {
  store: Store;
  /** Secure in production (secureRng); seeded in tests. */
  rng: Rng;
  now?: () => number;
  /** false in unit tests: no setTimeout, disconnects apply at once, call tickRoom() by hand. */
  timers?: boolean;
  disconnectGraceMs?: number;
}

export interface Listeners {
  onChange?: (code: string) => void;
  onChat?: (code: string, message: ChatMessage) => void;
  onClosed?: (code: string) => void;
}

const newId = () => randomBytes(9).toString("base64url");
const newToken = () => randomBytes(32).toString("base64url");

export class RoomManager {
  private readonly store: Store;
  private readonly rng: Rng;
  private readonly now: () => number;
  private readonly timers: boolean;
  private readonly disconnectGraceMs: number;
  private listeners: Listeners = {};
  private closed = false;

  private readonly rooms = new Map<string, Room>();
  private readonly wakeTimers = new Map<string, NodeJS.Timeout>();
  private readonly dropTimers = new Map<string, NodeJS.Timeout>();
  private readonly connections = new Map<string, number>();
  private readonly chatTimes = new Map<string, number[]>();

  constructor(options: ManagerOptions) {
    this.store = options.store;
    this.rng = options.rng;
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? true;
    this.disconnectGraceMs = options.disconnectGraceMs ?? DISCONNECT_GRACE_MS;
  }

  setListeners(listeners: Listeners): void {
    this.listeners = listeners;
  }

  /** Restores every room after a restart. Everyone starts disconnected, with a grace period to come back. */
  load(): void {
    const reconnectBy = this.now() + RESTART_GRACE_MS;
    for (const stored of this.store.loadRooms()) {
      let session = stored.session;
      // Rooms saved by older versions may hold a turn timer that is no longer offered.
      const turnTimer = normalizeTurnTimer(session.settings?.turnTimer);
      if (session.settings?.turnTimer !== turnTimer) session = { ...session, settings: { ...session.settings, turnTimer } };
      for (const seat of [...session.seats, ...session.waiting]) {
        if (!seat.isBot && seat.connected) session = setConnected(session, seat.id, false, reconnectBy);
      }
      const members = new Map(this.store.membersOf(stored.code).map((m) => [m.playerId, m]));
      const room: Room = { code: stored.code, hostId: stored.hostId, session, members, createdAt: stored.createdAt };
      this.rooms.set(room.code, room);
      this.commit(room, session);
    }
  }

  /** Stops all timers. Disconnects that arrive afterwards (e.g. while sockets close) are ignored. */
  close(): void {
    this.closed = true;
    for (const timer of [...this.wakeTimers.values(), ...this.dropTimers.values()]) clearTimeout(timer);
    this.wakeTimers.clear();
    this.dropTimers.clear();
  }

  // -------------------------------------------------------------------------
  // Joining

  /**
   * Play with Bots: a normal room (same engine, rules and server) with 1–9 bots,
   * the chosen difficulty and turn timer, started straight away. The creator is host,
   * so they can play again, change settings or invite friends later.
   */
  createPracticeRoom(nameInput: unknown, avatarInput: unknown, optionsInput: unknown): Joined {
    const raw = (typeof optionsInput === "object" && optionsInput !== null ? optionsInput : {}) as Record<string, unknown>;
    const bots = raw.bots;
    if (typeof bots !== "number" || !Number.isInteger(bots) || bots < 1 || bots > MAX_PLAYERS - 1) {
      throw new RoomError("invalid_action");
    }
    if (raw.botDifficulty !== "easy" && raw.botDifficulty !== "hard") throw new SessionError("invalid_setting");
    if (!TURN_TIMER_CHOICES.includes(raw.turnTimer as TurnTimerSeconds)) throw new SessionError("invalid_setting");
    const joined = this.createRoom(nameInput, avatarInput);
    try {
      this.updateSettings(joined.code, joined.playerId, { botDifficulty: raw.botDifficulty, turnTimer: raw.turnTimer });
      for (let i = 0; i < bots; i++) this.addBot(joined.code, joined.playerId);
      this.start(joined.code, joined.playerId);
    } catch (err) {
      this.leave(joined.code, joined.playerId); // don't leave a half-made room behind
      throw err;
    }
    return joined;
  }

  createRoom(nameInput: unknown, avatarInput: unknown): Joined {
    const name = sanitizeName(nameInput);
    if (!name) throw new RoomError("invalid_name");
    let code = generateRoomCode(this.rng);
    while (this.rooms.has(code) || this.store.roomExists(code)) code = generateRoomCode(this.rng);

    const playerId = newId();
    const token = newToken();
    const now = this.now();
    const session = addPlayer(createSession({ turnTimer: DEFAULT_TURN_TIMER }), { id: playerId, name });
    const room: Room = { code, hostId: playerId, session, members: new Map(), createdAt: now };
    const member = this.newMember(code, playerId, name, sanitizeAvatar(avatarInput), false);

    this.store.transaction(() => {
      this.store.saveRoom({ code, hostId: playerId, session, updatedAt: now }, now);
      this.store.insertMember(member, token);
    });
    room.members.set(playerId, member);
    this.rooms.set(code, room);
    this.listeners.onChange?.(code);
    return { code, playerId, token };
  }

  joinRoom(codeInput: unknown, nameInput: unknown, avatarInput: unknown): Joined {
    const room = this.roomByInput(codeInput);
    const name = sanitizeName(nameInput);
    if (!name) throw new RoomError("invalid_name");

    const playerId = newId();
    const token = newToken();
    const session = addPlayer(room.session, { id: playerId, name });
    const member = this.newMember(room.code, playerId, name, sanitizeAvatar(avatarInput), false);
    this.store.transaction(() => {
      this.store.insertMember(member, token);
      this.save(room, session);
    });
    room.members.set(playerId, member);
    this.commit(room, session);
    return { code: room.code, playerId, token };
  }

  /** Finds the seat the token belongs to, if it is a member of that room. */
  resume(codeInput: unknown, token: unknown): { code: string; playerId: string } {
    const code = typeof codeInput === "string" ? normalizeRoomCode(codeInput) : null;
    if (!code || typeof token !== "string" || token.length === 0) throw new RoomError("invalid_session");
    const member = this.store.memberByToken(token);
    const room = this.rooms.get(code);
    if (!member || member.roomCode !== code || !room || !room.members.has(member.playerId)) {
      throw new RoomError("invalid_session");
    }
    return { code, playerId: member.playerId };
  }

  /** A socket for this player opened. */
  connect(code: string, playerId: string): void {
    const room = this.requireMember(code, playerId);
    this.connections.set(playerId, this.connectionsFor(playerId) + 1);
    const drop = this.dropTimers.get(playerId);
    if (drop) {
      clearTimeout(drop);
      this.dropTimers.delete(playerId);
    }
    if (this.seatOf(room, playerId)?.connected === false) {
      this.commit(room, setConnected(room.session, playerId, true, this.now()));
    }
  }

  /** A socket for this player closed. The seat goes on autopilot after a grace period. */
  disconnect(code: string, playerId: string): void {
    if (this.closed) return;
    const left = Math.max(0, this.connectionsFor(playerId) - 1);
    this.connections.set(playerId, left);
    if (left > 0) return;
    if (!this.timers || this.disconnectGraceMs === 0) {
      this.markDisconnected(code, playerId);
      return;
    }
    this.dropTimers.set(
      playerId,
      setTimeout(() => {
        this.dropTimers.delete(playerId);
        this.markDisconnected(code, playerId);
      }, this.disconnectGraceMs),
    );
  }

  private markDisconnected(code: string, playerId: string): void {
    const room = this.rooms.get(code);
    if (this.closed || !room || this.connectionsFor(playerId) > 0) return;
    if (this.seatOf(room, playerId)?.connected) {
      this.commit(room, setConnected(room.session, playerId, false, this.now()));
    }
  }

  /**
   * Leaves for good (unlike a disconnect, which keeps the seat for reconnection).
   * In the lobby the seat is removed. During a round a bot takes over the seat and hand,
   * keeping the name and avatar; the host can remove that bot in the lobby afterwards.
   * The departing player's resume token is revoked either way.
   */
  leave(code: string, playerId: string): void {
    const room = this.requireMember(code, playerId);
    const member = room.members.get(playerId)!;
    const dealtIn = roundInProgress(room.session) && room.session.game!.players.some((p) => p.id === playerId);
    let session: Session;
    this.connections.delete(playerId);
    this.store.deleteMember(playerId);
    if (dealtIn && !member.isBot) {
      session = handOverToBot(room.session, playerId, this.now());
      const bot = { ...member, isBot: true, ready: false };
      room.members.set(playerId, bot);
      this.store.insertMember(bot, null);
    } else {
      session = removePlayer(room.session, playerId, this.now());
      room.members.delete(playerId);
    }

    const humans = this.orderedMembers(room, session).filter((m) => !m.isBot);
    if (humans.length === 0) {
      this.deleteRoom(room.code);
      return;
    }
    if (room.hostId === playerId) room.hostId = humans[0]!.playerId;
    this.commit(room, session);
  }

  // -------------------------------------------------------------------------
  // Lobby (host only unless noted)

  addBot(code: string, by: string): string {
    const room = this.requireHost(code, by);
    const taken = new Set([...room.session.seats, ...room.session.waiting].map((s) => s.name));
    let n = 1;
    while (taken.has(`Bot ${n}`)) n++;
    const id = newId();
    const session = addPlayer(room.session, { id, name: `Bot ${n}`, isBot: true });
    const member = this.newMember(room.code, id, `Bot ${n}`, randomAvatar(this.rng), true);
    this.store.transaction(() => {
      this.store.insertMember(member, null);
      this.save(room, session);
    });
    room.members.set(id, member);
    this.commit(room, session);
    return id;
  }

  removeBot(code: string, by: string, botId: unknown): void {
    const room = this.requireHost(code, by);
    const bot = typeof botId === "string" ? room.members.get(botId) : undefined;
    if (!bot?.isBot) throw new RoomError("bot_not_found");
    const playing = room.session.game?.players.some((p) => p.id === bot.playerId) ?? false;
    // A bot dealt into the current round stays until it ends.
    if (roundInProgress(room.session) && playing) throw new SessionError("round_in_progress");
    const session = removePlayer(room.session, bot.playerId, this.now());
    room.members.delete(bot.playerId);
    this.store.deleteMember(bot.playerId);
    this.commit(room, session);
  }

  updateSettings(code: string, by: string, input: unknown): void {
    const room = this.requireHost(code, by);
    const raw = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const changes: Partial<SessionSettings> = {};
    if ("turnTimer" in raw) changes.turnTimer = raw.turnTimer as SessionSettings["turnTimer"];
    if ("botDifficulty" in raw) changes.botDifficulty = raw.botDifficulty as Difficulty;
    this.commit(room, updateSettings(room.session, changes));
  }

  /** Any member. */
  setReady(code: string, playerId: string, ready: unknown): void {
    const room = this.requireMember(code, playerId);
    const member = room.members.get(playerId)!;
    member.ready = ready === true;
    this.store.updateMember(member);
    this.commit(room, room.session);
  }

  /** Any member: change name and/or avatar. */
  updateProfile(code: string, playerId: string, input: unknown): void {
    const room = this.requireMember(code, playerId);
    const raw = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const member = room.members.get(playerId)!;
    let session = room.session;
    if ("name" in raw) {
      const name = sanitizeName(raw.name);
      if (!name) throw new RoomError("invalid_name");
      member.name = name;
      session = {
        ...session,
        seats: session.seats.map((s) => (s.id === playerId ? { ...s, name } : s)),
        waiting: session.waiting.map((s) => (s.id === playerId ? { ...s, name } : s)),
      };
    }
    if ("avatar" in raw) member.avatar = sanitizeAvatar(raw.avatar);
    this.store.updateMember(member);
    this.commit(room, session);
  }

  /** Starts the first round or the next one ("Play again"). */
  start(code: string, by: string): void {
    const room = this.requireHost(code, by);
    let session = room.session;
    // Seats of players who left during the last round are released now.
    for (const seat of session.seats) {
      if (!room.members.has(seat.id)) session = removePlayer(session, seat.id, this.now());
    }
    session = startRound(session, { rng: this.rng, now: this.now() });
    for (const member of room.members.values()) {
      if (member.ready) {
        member.ready = false;
        this.store.updateMember(member);
      }
    }
    this.commit(room, session);
  }

  // -------------------------------------------------------------------------
  // Playing

  /** `type` is the socket event: play, draw or lastCard. */
  play(code: string, playerId: string, type: "play" | "draw" | "lastCard" | "catch", payload: unknown): void {
    const room = this.requireMember(code, playerId);
    const action = parseAction(playerId, type, payload);
    this.commit(room, act(room.session, action, { rng: this.rng, now: this.now() }));
  }

  /** Applies whatever is due: Last card penalties and one autopilot move. */
  tickRoom(code: string): void {
    const room = this.rooms.get(code);
    if (this.closed || !room) return;
    const next = tick(room.session, { rng: this.rng, now: this.now() });
    if (next !== room.session) this.commit(room, next);
    else this.schedule(room);
  }

  // -------------------------------------------------------------------------
  // Chat

  chat(code: string, playerId: string, input: unknown): ChatMessage {
    const room = this.requireMember(code, playerId);
    const text = sanitizeChat(input);
    if (!text) throw new RoomError("invalid_message");

    const now = this.now();
    const recent = (this.chatTimes.get(playerId) ?? []).filter((t) => t > now - CHAT_RATE_LIMIT.windowMs);
    if (recent.length >= CHAT_RATE_LIMIT.count) throw new RoomError("chat_rate_limited");
    recent.push(now);
    this.chatTimes.set(playerId, recent);

    const member = room.members.get(playerId)!;
    const message = this.store.addChat(room.code, { playerId, name: member.name, text, at: now });
    this.listeners.onChat?.(room.code, message);
    return message;
  }

  chatHistory(code: string): ChatMessage[] {
    return this.store.recentChat(code, CHAT_HISTORY_LIMIT);
  }

  // -------------------------------------------------------------------------
  // Views

  hasRoom(code: string): boolean {
    return this.rooms.has(code);
  }

  /** Raw session, for tests and diagnostics only. Never send it to a client. */
  sessionOf(code: string): Session | null {
    return this.rooms.get(code)?.session ?? null;
  }

  viewFor(code: string, playerId: string): RoomView {
    const room = this.rooms.get(code);
    if (!room) throw new RoomError("room_not_found");
    const session = sessionViewFor(room.session, playerId);
    const toView = (waiting: boolean) => (seat: SessionView["seats"][number]): MemberView => {
      const member = room.members.get(seat.id);
      return {
        id: seat.id,
        name: seat.name,
        avatar: member?.avatar ?? DEFAULT_AVATAR,
        isBot: seat.isBot,
        difficulty: seat.difficulty,
        connected: seat.connected,
        ready: member?.ready ?? false,
        wins: seat.wins,
        isHost: seat.id === room.hostId,
        waiting,
      };
    };
    return {
      code: room.code,
      you: playerId,
      hostId: room.hostId,
      members: [...session.seats.map(toView(false)), ...session.waiting.map(toView(true))],
      session,
      serverNow: this.now(),
    };
  }

  /** Deletes rooms idle for a day with nobody connected. */
  cleanupIdleRooms(): number {
    let removed = 0;
    for (const code of this.store.idleRooms(this.now() - IDLE_ROOM_MS)) {
      const room = this.rooms.get(code);
      const anyoneHere = room && [...room.members.keys()].some((id) => this.connectionsFor(id) > 0);
      if (!anyoneHere) {
        this.deleteRoom(code);
        removed++;
      }
    }
    return removed;
  }

  // -------------------------------------------------------------------------
  // Internals

  private newMember(roomCode: string, playerId: string, name: string, avatar: Avatar, isBot: boolean): StoredMember {
    return { playerId, roomCode, name, avatar, isBot, ready: false, joinedAt: this.now() };
  }

  private roomByInput(codeInput: unknown): Room {
    const code = typeof codeInput === "string" ? normalizeRoomCode(codeInput) : null;
    const room = code ? this.rooms.get(code) : undefined;
    if (!room) throw new RoomError("room_not_found");
    return room;
  }

  private requireMember(code: string, playerId: string): Room {
    const room = this.rooms.get(code);
    if (!room) throw new RoomError("room_not_found");
    if (!room.members.has(playerId)) throw new RoomError("not_member");
    return room;
  }

  private requireHost(code: string, playerId: string): Room {
    const room = this.requireMember(code, playerId);
    if (room.hostId !== playerId) throw new RoomError("not_host");
    return room;
  }

  private seatOf(room: Room, playerId: string) {
    return [...room.session.seats, ...room.session.waiting].find((s) => s.id === playerId);
  }

  private orderedMembers(room: Room, session: Session): StoredMember[] {
    const order = [...session.seats, ...session.waiting].map((s) => s.id);
    return [...room.members.values()].sort((a, b) => order.indexOf(a.playerId) - order.indexOf(b.playerId));
  }

  private connectionsFor(playerId: string): number {
    return this.connections.get(playerId) ?? 0;
  }

  private save(room: Room, session: Session): void {
    this.store.saveRoom({ code: room.code, hostId: room.hostId, session, updatedAt: this.now() }, room.createdAt);
  }

  /** Persists the new session, tells listeners and re-arms the room's timer. */
  private commit(room: Room, session: Session): void {
    room.session = session;
    this.save(room, session);
    this.listeners.onChange?.(room.code);
    this.schedule(room);
  }

  private schedule(room: Room): void {
    const existing = this.wakeTimers.get(room.code);
    if (existing) clearTimeout(existing);
    this.wakeTimers.delete(room.code);
    if (!this.timers || this.closed) return;
    const at = nextWakeAt(room.session);
    if (at === null) return;
    const delay = Math.max(0, at - this.now());
    this.wakeTimers.set(
      room.code,
      setTimeout(() => this.tickRoom(room.code), delay),
    );
  }

  private deleteRoom(code: string): void {
    const timer = this.wakeTimers.get(code);
    if (timer) clearTimeout(timer);
    this.wakeTimers.delete(code);
    const room = this.rooms.get(code);
    for (const id of room?.members.keys() ?? []) {
      this.connections.delete(id);
      this.chatTimes.delete(id);
    }
    this.rooms.delete(code);
    this.store.deleteRoom(code);
    this.listeners.onClosed?.(code);
  }
}

/** Builds an engine action from an untrusted client payload. */
export function parseAction(playerId: string, type: string, payload: unknown): Action {
  const raw = (typeof payload === "object" && payload !== null ? payload : {}) as Record<string, unknown>;
  switch (type) {
    case "draw":
      return { type: "draw", playerId };
    case "lastCard":
      return { type: "callLastCard", playerId };
    case "catch":
      if (typeof raw.targetId !== "string") throw new RoomError("invalid_action");
      return { type: "catchLastCard", playerId, targetId: raw.targetId };
    case "play": {
      if (typeof raw.cardId !== "string") throw new RoomError("invalid_action");
      const action: Extract<Action, { type: "play" }> = { type: "play", playerId, cardId: raw.cardId };
      if (raw.color !== undefined) {
        if (!isColor(raw.color)) throw new RoomError("invalid_action");
        action.color = raw.color;
      }
      if (raw.targetId !== undefined) {
        if (typeof raw.targetId !== "string") throw new RoomError("invalid_action");
        action.targetId = raw.targetId;
      }
      if (raw.declareLastCard === true) action.declareLastCard = true;
      return action;
    }
    default:
      throw new RoomError("invalid_action");
  }
}
