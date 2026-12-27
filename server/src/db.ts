import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Avatar, Session } from "@gc/shared";
import Database from "better-sqlite3";

export interface StoredRoom {
  code: string;
  hostId: string;
  session: Session;
  createdAt: number;
  updatedAt: number;
}

export interface StoredMember {
  playerId: string;
  roomCode: string;
  name: string;
  avatar: Avatar;
  isBot: boolean;
  ready: boolean;
  joinedAt: number;
}

export interface ChatMessage {
  id: number;
  playerId: string;
  name: string;
  text: string;
  at: number;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS rooms (
  code        TEXT PRIMARY KEY,
  host_id     TEXT NOT NULL,
  session     TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  player_id   TEXT PRIMARY KEY,
  room_code   TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  token_hash  TEXT UNIQUE,
  name        TEXT NOT NULL,
  avatar      TEXT NOT NULL,
  is_bot      INTEGER NOT NULL DEFAULT 0,
  ready       INTEGER NOT NULL DEFAULT 0,
  joined_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS members_room ON members(room_code);
CREATE TABLE IF NOT EXISTS chat (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  room_code   TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  player_id   TEXT NOT NULL,
  name        TEXT NOT NULL,
  text        TEXT NOT NULL,
  at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_room ON chat(room_code, id);
`;

interface MemberRow {
  player_id: string;
  room_code: string;
  name: string;
  avatar: string;
  is_bot: number;
  ready: number;
  joined_at: number;
}

const toMember = (row: MemberRow): StoredMember => ({
  playerId: row.player_id,
  roomCode: row.room_code,
  name: row.name,
  avatar: JSON.parse(row.avatar) as Avatar,
  isBot: row.is_bot === 1,
  ready: row.ready === 1,
  joinedAt: row.joined_at,
});

/** All persistence. Synchronous: better-sqlite3 writes take microseconds. */
export class Store {
  private readonly db: Database.Database;

  /** Pass ":memory:" in tests. */
  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  roomExists(code: string): boolean {
    return this.db.prepare("SELECT 1 FROM rooms WHERE code = ?").get(code) !== undefined;
  }

  saveRoom(room: Omit<StoredRoom, "createdAt">, createdAt = room.updatedAt): void {
    this.db
      .prepare(
        `INSERT INTO rooms (code, host_id, session, created_at, updated_at)
         VALUES (@code, @hostId, @session, @createdAt, @updatedAt)
         ON CONFLICT(code) DO UPDATE SET host_id = @hostId, session = @session, updated_at = @updatedAt`,
      )
      .run({ ...room, session: JSON.stringify(room.session), createdAt });
  }

  loadRooms(): StoredRoom[] {
    const rows = this.db.prepare("SELECT * FROM rooms").all() as {
      code: string;
      host_id: string;
      session: string;
      created_at: number;
      updated_at: number;
    }[];
    return rows.map((r) => ({
      code: r.code,
      hostId: r.host_id,
      session: JSON.parse(r.session) as Session,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  deleteRoom(code: string): void {
    this.db.prepare("DELETE FROM rooms WHERE code = ?").run(code);
  }

  /** Rooms untouched since `before`; returns their codes. */
  idleRooms(before: number): string[] {
    return (this.db.prepare("SELECT code FROM rooms WHERE updated_at < ?").all(before) as { code: string }[]).map(
      (r) => r.code,
    );
  }

  /** Bots have no token. */
  insertMember(member: StoredMember, token: string | null): void {
    this.db
      .prepare(
        `INSERT INTO members (player_id, room_code, token_hash, name, avatar, is_bot, ready, joined_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        member.playerId,
        member.roomCode,
        token === null ? null : hashToken(token),
        member.name,
        JSON.stringify(member.avatar),
        member.isBot ? 1 : 0,
        member.ready ? 1 : 0,
        member.joinedAt,
      );
  }

  updateMember(member: StoredMember): void {
    this.db
      .prepare("UPDATE members SET name = ?, avatar = ?, ready = ? WHERE player_id = ?")
      .run(member.name, JSON.stringify(member.avatar), member.ready ? 1 : 0, member.playerId);
  }

  deleteMember(playerId: string): void {
    this.db.prepare("DELETE FROM members WHERE player_id = ?").run(playerId);
  }

  membersOf(code: string): StoredMember[] {
    const rows = this.db
      .prepare("SELECT * FROM members WHERE room_code = ? ORDER BY joined_at, rowid")
      .all(code) as MemberRow[];
    return rows.map(toMember);
  }

  memberByToken(token: string): StoredMember | null {
    const row = this.db.prepare("SELECT * FROM members WHERE token_hash = ?").get(hashToken(token)) as
      | MemberRow
      | undefined;
    return row ? toMember(row) : null;
  }

  addChat(code: string, message: Omit<ChatMessage, "id">): ChatMessage {
    const result = this.db
      .prepare("INSERT INTO chat (room_code, player_id, name, text, at) VALUES (?, ?, ?, ?, ?)")
      .run(code, message.playerId, message.name, message.text, message.at);
    return { id: Number(result.lastInsertRowid), ...message };
  }

  recentChat(code: string, limit: number): ChatMessage[] {
    const rows = this.db
      .prepare(
        `SELECT id, player_id, name, text, at FROM chat WHERE room_code = ? ORDER BY id DESC LIMIT ?`,
      )
      .all(code, limit) as { id: number; player_id: string; name: string; text: string; at: number }[];
    return rows
      .reverse()
      .map((r) => ({ id: r.id, playerId: r.player_id, name: r.name, text: r.text, at: r.at }));
  }

  /** Runs several writes atomically. */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }
}
