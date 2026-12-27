/** What the server sends to clients over Socket.IO. */
import type { Difficulty } from "./bot.js";
import type { Avatar } from "./profile.js";
import type { SessionView } from "./session.js";

export interface MemberView {
  id: string;
  name: string;
  avatar: Avatar;
  isBot: boolean;
  difficulty: Difficulty | null;
  connected: boolean;
  ready: boolean;
  wins: number;
  isHost: boolean;
  /** Joined during a round; plays from the next one. */
  waiting: boolean;
}

/** Everything one client receives about its room. */
export interface RoomView {
  code: string;
  you: string;
  hostId: string;
  /** Seat order, then late arrivals. */
  members: MemberView[];
  session: SessionView;
  /** Server clock when this view was sent, so clients can show timers despite clock drift. */
  serverNow: number;
}

export interface ChatMessage {
  id: number;
  playerId: string;
  name: string;
  text: string;
  at: number;
}

export type AckResult<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string };

export interface JoinedReply {
  code: string;
  playerId: string;
  token: string;
}
