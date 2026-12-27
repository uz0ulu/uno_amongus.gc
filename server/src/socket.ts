import type { Server, Socket } from "socket.io";
import { RoomError, type RoomManager } from "./rooms.js";

/**
 * Client → server events (all take an optional acknowledgement callback that
 * receives { ok: true, ... } or { ok: false, error }):
 *   room:create { name, avatar }      → { code, playerId, token }
 *   room:join   { code, name, avatar } → { code, playerId, token }
 *   room:resume { code, token }       → { code, playerId }
 *   room:practice { name, avatar, options: { bots, botDifficulty, turnTimer } },
 *   room:leave, room:start, room:addBot, room:removeBot { botId },
 *   room:settings { turnTimer?, botDifficulty? }, room:ready { ready },
 *   room:profile { name?, avatar? },
 *   game:play { cardId, color?, targetId?, declareLastCard? }, game:draw, game:lastCard,
 *   game:catch { targetId },
 *   chat:send { text }
 *
 * Server → client:
 *   room:state  RoomView (personal: your hand only)
 *   chat:history ChatMessage[], chat:message ChatMessage
 *   room:closed
 */

type AckResult = { ok: true; [key: string]: unknown } | { ok: false; error: string };
type Ack = (result: AckResult) => void;

interface SocketData {
  code?: string;
  playerId?: string;
}

const channel = (code: string) => `room:${code}`;

function errorCode(err: unknown): string {
  if (typeof err === "object" && err !== null && "code" in err && typeof err.code === "string") return err.code;
  console.error(err);
  return "server_error";
}

export function attachSockets(io: Server, manager: RoomManager): void {
  const socketsIn = (code: string): Socket[] => {
    const ids = io.sockets.adapter.rooms.get(channel(code));
    if (!ids) return [];
    return [...ids].map((id) => io.sockets.sockets.get(id)).filter((s): s is Socket => s !== undefined);
  };

  manager.setListeners({
    onChange(code) {
      for (const socket of socketsIn(code)) {
        const { playerId } = socket.data as SocketData;
        if (playerId) socket.emit("room:state", manager.viewFor(code, playerId));
      }
    },
    onChat(code, message) {
      io.to(channel(code)).emit("chat:message", message);
    },
    onClosed(code) {
      for (const socket of socketsIn(code)) {
        socket.emit("room:closed");
        socket.leave(channel(code));
        socket.data = {};
      }
    },
  });

  io.on("connection", (socket) => {
    const data = () => socket.data as SocketData;

    const unbind = () => {
      const { code, playerId } = data();
      if (code && playerId) {
        socket.leave(channel(code));
        socket.data = {};
        manager.disconnect(code, playerId);
      }
    };

    const bind = (code: string, playerId: string) => {
      unbind();
      socket.data = { code, playerId } satisfies SocketData;
      socket.join(channel(code));
      manager.connect(code, playerId);
      socket.emit("room:state", manager.viewFor(code, playerId));
      socket.emit("chat:history", manager.chatHistory(code));
    };

    const handle = (event: string, fn: (payload: Record<string, unknown>) => object | void) => {
      socket.on(event, (payload: unknown, ack?: unknown) => {
        // Allow events sent without a payload but with an ack.
        if (typeof payload === "function" && ack === undefined) {
          ack = payload;
          payload = undefined;
        }
        const reply = typeof ack === "function" ? (ack as Ack) : () => {};
        const body = (typeof payload === "object" && payload !== null ? payload : {}) as Record<string, unknown>;
        try {
          reply({ ok: true, ...(fn(body) ?? {}) });
        } catch (err) {
          reply({ ok: false, error: errorCode(err) });
        }
      });
    };

    /** Runs `fn` with the room and player this socket is bound to. */
    const inRoom = (fn: (code: string, playerId: string, body: Record<string, unknown>) => object | void) =>
      (body: Record<string, unknown>) => {
        const { code, playerId } = data();
        if (!code || !playerId) throw new RoomError("not_in_room");
        return fn(code, playerId, body);
      };

    handle("room:create", (body) => {
      const joined = manager.createRoom(body.name, body.avatar);
      bind(joined.code, joined.playerId);
      return joined;
    });

    handle("room:practice", (body) => {
      const joined = manager.createPracticeRoom(body.name, body.avatar, body.options);
      bind(joined.code, joined.playerId);
      return joined;
    });

    handle("room:join", (body) => {
      const joined = manager.joinRoom(body.code, body.name, body.avatar);
      bind(joined.code, joined.playerId);
      return joined;
    });

    handle("room:resume", (body) => {
      const resumed = manager.resume(body.code, body.token);
      bind(resumed.code, resumed.playerId);
      return resumed;
    });

    handle(
      "room:leave",
      inRoom((code, playerId) => {
        socket.leave(channel(code));
        socket.data = {};
        manager.leave(code, playerId);
      }),
    );

    handle("room:start", inRoom((code, playerId) => manager.start(code, playerId)));
    handle("room:addBot", inRoom((code, playerId) => ({ botId: manager.addBot(code, playerId) })));
    handle("room:removeBot", inRoom((code, playerId, body) => manager.removeBot(code, playerId, body.botId)));
    handle("room:settings", inRoom((code, playerId, body) => manager.updateSettings(code, playerId, body)));
    handle("room:ready", inRoom((code, playerId, body) => manager.setReady(code, playerId, body.ready)));
    handle("room:profile", inRoom((code, playerId, body) => manager.updateProfile(code, playerId, body)));

    handle("game:play", inRoom((code, playerId, body) => manager.play(code, playerId, "play", body)));
    handle("game:draw", inRoom((code, playerId) => manager.play(code, playerId, "draw", undefined)));
    handle("game:lastCard", inRoom((code, playerId) => manager.play(code, playerId, "lastCard", undefined)));
    handle("game:catch", inRoom((code, playerId, body) => manager.play(code, playerId, "catch", body)));

    handle(
      "chat:send",
      inRoom((code, playerId, body) => {
        manager.chat(code, playerId, body.text);
      }),
    );

    socket.on("disconnect", unbind);
  });
}
