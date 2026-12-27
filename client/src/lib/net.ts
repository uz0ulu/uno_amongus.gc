import type { AckResult, Avatar, ChatMessage, Color, JoinedReply, RoomView } from "@gc/shared";
import { useSyncExternalStore } from "react";
import { type Socket, io } from "socket.io-client";
import { loadSeat, saveSeat } from "./storage";

export interface Bubble {
  id: number;
  playerId: string;
  text: string;
}

export interface NetState {
  status: "connecting" | "online" | "offline";
  /** True while a saved seat is being resumed, so the home screen doesn't flash. */
  resuming: boolean;
  view: RoomView | null;
  chat: ChatMessage[];
  /** Recent messages shown as speech bubbles at the sender's seat. */
  bubbles: Bubble[];
  /** serverNow − Date.now(), for timers. */
  clockOffset: number;
}

export interface PlayPayload {
  cardId: string;
  color?: Color;
  targetId?: string;
}

const BUBBLE_MS = 4000;
const CHAT_KEEP = 100;

class Net {
  private state: NetState;
  private readonly listeners = new Set<() => void>();
  private readonly socket: Socket;

  constructor() {
    this.state = {
      status: "connecting",
      resuming: loadSeat() !== null,
      view: null,
      chat: [],
      bubbles: [],
      clockOffset: 0,
    };
    this.socket = io({ transports: ["websocket", "polling"] });

    this.socket.on("connect", () => {
      this.set({ status: "online" });
      const seat = loadSeat();
      if (seat) void this.resume(seat.code, seat.token);
      else this.set({ resuming: false });
    });
    this.socket.on("disconnect", () => this.set({ status: "offline" }));
    this.socket.on("room:state", (view: RoomView) => {
      this.set({ view, clockOffset: view.serverNow - Date.now() });
    });
    this.socket.on("chat:history", (chat: ChatMessage[]) => this.set({ chat }));
    this.socket.on("chat:message", (message: ChatMessage) => {
      const bubble = { id: message.id, playerId: message.playerId, text: message.text };
      this.set({
        chat: [...this.state.chat, message].slice(-CHAT_KEEP),
        bubbles: [...this.state.bubbles.filter((b) => b.playerId !== message.playerId), bubble],
      });
      setTimeout(() => this.set({ bubbles: this.state.bubbles.filter((b) => b.id !== bubble.id) }), BUBBLE_MS);
    });
    this.socket.on("room:closed", () => this.clearRoom());
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.state;

  private set(partial: Partial<NetState>) {
    this.state = { ...this.state, ...partial };
    for (const listener of this.listeners) listener();
  }

  private clearRoom() {
    saveSeat(null);
    this.set({ view: null, chat: [], bubbles: [] });
  }

  private async request<T extends object = object>(event: string, payload: object = {}): Promise<AckResult<T>> {
    if (!this.socket.connected) return { ok: false, error: "offline" };
    try {
      return (await this.socket.timeout(8000).emitWithAck(event, payload)) as AckResult<T>;
    } catch {
      return { ok: false, error: "timeout" };
    }
  }

  async create(name: string, avatar: Avatar) {
    const reply = await this.request<JoinedReply>("room:create", { name, avatar });
    if (reply.ok) saveSeat({ code: reply.code, token: reply.token });
    return reply;
  }

  async join(code: string, name: string, avatar: Avatar) {
    const reply = await this.request<JoinedReply>("room:join", { code, name, avatar });
    if (reply.ok) saveSeat({ code: reply.code, token: reply.token });
    return reply;
  }

  /** Play with Bots: a fresh room with bots, started at once. */
  async practice(name: string, avatar: Avatar, options: { bots: number; botDifficulty: string; turnTimer: number }) {
    const reply = await this.request<JoinedReply>("room:practice", { name, avatar, options });
    if (reply.ok) saveSeat({ code: reply.code, token: reply.token });
    return reply;
  }

  private async resume(code: string, token: string) {
    const reply = await this.request("room:resume", { code, token });
    // The room is gone or we were removed: forget the seat and show the home screen.
    if (!reply.ok && reply.error !== "offline" && reply.error !== "timeout") this.clearRoom();
    this.set({ resuming: false });
    return reply;
  }

  /**
   * Leaves on purpose. Once the server answers, forget the room and its saved seat so a
   * refresh never rejoins it. (Losing the connection is different: the seat is kept.)
   * If the server can't be reached the seat is still forgotten: the player chose to go.
   */
  async leave() {
    const reply = await this.request("room:leave");
    this.clearRoom();
    return reply;
  }

  start = () => this.request("room:start");
  addBot = () => this.request("room:addBot");
  removeBot = (botId: string) => this.request("room:removeBot", { botId });
  settings = (changes: { turnTimer?: number; botDifficulty?: string }) => this.request("room:settings", changes);
  ready = (ready: boolean) => this.request("room:ready", { ready });
  profile = (changes: { name?: string; avatar?: Avatar }) => this.request("room:profile", changes);
  play = (payload: PlayPayload) => this.request("game:play", payload);
  draw = () => this.request("game:draw");
  lastCard = () => this.request("game:lastCard");
  catchLastCard = (targetId: string) => this.request("game:catch", { targetId });
  sendChat = (text: string) => this.request("chat:send", { text });
}

let instance: Net | null = null;

export function getNet(): Net {
  instance ??= new Net();
  return instance;
}

export function useNet(): NetState {
  const net = getNet();
  return useSyncExternalStore(net.subscribe, net.getSnapshot);
}

/** Server time now, corrected for this device's clock. */
export function serverNow(offset: number): number {
  return Date.now() + offset;
}

const MESSAGES: Record<string, string> = {
  room_not_found: "No room with that code. Check it and try again.",
  room_full: "That room is full (10 players).",
  invalid_name: "Enter your name first.",
  invalid_session: "That game has ended.",
  offline: "You're offline. Reconnecting…",
  timeout: "The server didn't answer. Try again.",
  not_host: "Only the host can do that.",
  not_enough_players: "Add a player or a bot to start.",
  round_in_progress: "Wait for this round to finish.",
  chat_rate_limited: "Slow down a little.",
};

export function errorMessage(code: string): string {
  return MESSAGES[code] ?? "Something went wrong. Try again.";
}
