import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DEFAULT_AVATAR } from "@gc/shared";
import { Server } from "socket.io";
import { type Socket as ClientSocket, io as connect } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage } from "./db.js";
import { Store } from "./db.js";
import { RoomManager, type RoomView } from "./rooms.js";
import { secureRng } from "./secureRng.js";
import { attachSockets } from "./socket.js";

type Reply = { ok: boolean; error?: string; code?: string; playerId?: string; token?: string };

let io: Server;
let store: Store;
let manager: RoomManager;
let url: string;
const clients: ClientSocket[] = [];

beforeEach(async () => {
  const httpServer = createServer();
  io = new Server(httpServer);
  store = new Store(":memory:");
  manager = new RoomManager({ store, rng: secureRng, disconnectGraceMs: 100 });
  attachSockets(io, manager);
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.disconnect();
  manager.close();
  await new Promise<void>((resolve) => io.close(() => resolve()));
  store.close();
});

/** A connected client that records every room:state it receives. */
async function client() {
  const socket = connect(url, { transports: ["websocket"], forceNew: true, reconnection: false });
  clients.push(socket);
  const states: RoomView[] = [];
  socket.on("room:state", (view: RoomView) => states.push(view));
  await new Promise<void>((resolve) => socket.on("connect", () => resolve()));
  const send = (event: string, payload: object = {}) => socket.emitWithAck(event, payload) as Promise<Reply>;
  const latest = () => states.at(-1)!;
  return { socket, states, send, latest };
}

function waitFor<T>(socket: ClientSocket, event: string, predicate: (value: T) => boolean = () => true, ms = 4000) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), ms);
    const listener = (value: T) => {
      if (!predicate(value)) return;
      clearTimeout(timer);
      socket.off(event, listener);
      resolve(value);
    };
    socket.on(event, listener);
  });
}

type Client = Awaited<ReturnType<typeof client>>;

/** Resolves with the latest state matching `predicate`, whether it already arrived or arrives later. */
function until(c: Client, predicate: (view: RoomView) => boolean, ms = 4000): Promise<RoomView> {
  const current = c.states.at(-1);
  if (current && predicate(current)) return Promise.resolve(current);
  return waitFor<RoomView>(c.socket, "room:state", predicate, ms);
}

/** Every card id in a state must be in the receiver's own hand or be the face-up top card. */
function expectOnlyOwnCards(states: RoomView[]) {
  for (const state of states) {
    const game = state.session.game;
    const allowed = new Set([...(game?.hand ?? []).map((c) => c.id), ...(game ? [game.topCard.id] : [])]);
    const seen = [...JSON.stringify(state).matchAll(/"id":"(c\d+)"/g)].map((m) => m[1]!);
    for (const id of seen) expect(allowed.has(id), `card ${id} leaked`).toBe(true);
  }
}

async function twoPlayerRoom() {
  const alice = await client();
  const created = await alice.send("room:create", { name: "Alice", avatar: DEFAULT_AVATAR });
  expect(created.ok).toBe(true);
  const bob = await client();
  const bothSeen = until(alice, (v) => v.members.length === 2);
  const joined = await bob.send("room:join", { code: created.code, name: "Bob", avatar: DEFAULT_AVATAR });
  expect(joined.ok).toBe(true);
  await bothSeen;
  return { alice, bob, code: created.code!, aliceJoin: created, bobJoin: joined };
}

describe("socket rooms", () => {
  it("creates and joins a room; both players see each other", async () => {
    const { alice, bob, code } = await twoPlayerRoom();
    expect(code).toMatch(/^[A-Z2-9]{6}$/);
    expect(alice.latest().members.map((m) => m.name)).toEqual(["Alice", "Bob"]);
    expect(bob.latest().members.map((m) => m.name)).toEqual(["Alice", "Bob"]);
    expect(bob.latest().you).not.toBe(alice.latest().you);
  });

  it("reports errors through the acknowledgement", async () => {
    const c = await client();
    expect(await c.send("room:join", { code: "ZZZZZZ", name: "X" })).toEqual({ ok: false, error: "room_not_found" });
    expect(await c.send("game:draw")).toEqual({ ok: false, error: "not_in_room" });
    expect(await c.send("room:resume", { code: "ZZZZZZ", token: "nope" })).toEqual({
      ok: false,
      error: "invalid_session",
    });
  });

  it("only the host can start; nobody can act out of turn", async () => {
    const { alice, bob } = await twoPlayerRoom();
    expect(await bob.send("room:start")).toEqual({ ok: false, error: "not_host" });
    expect((await alice.send("room:start")).ok).toBe(true);
    await until(bob, (v) => v.session.game !== null);

    const turn = alice.latest().session.game!.turnPlayerId;
    const idle = turn === alice.latest().you ? bob : alice;
    expect(await idle.send("game:draw")).toEqual({ ok: false, error: "not_your_turn" });
  });

  it("never sends one player's cards to another", async () => {
    const { alice, bob } = await twoPlayerRoom();
    await alice.send("room:start");
    await until(bob, (v) => v.session.game !== null);

    // A few turns of drawing, so hands change over time.
    // The acting client receives its new state before its acknowledgement, so it is always current.
    let fresh = alice;
    for (let i = 0; i < 6; i++) {
      const view = fresh.latest().session.game!;
      if (view.winnerId) break;
      const [mover, other] = view.turnPlayerId === alice.latest().you ? [alice, bob] : [bob, alice];
      const moverView = mover.latest().session.game!;
      const reply = moverView.forcedCardId
        ? await mover.send("game:play", { cardId: moverView.forcedCardId, color: "red", targetId: other.latest().you })
        : await mover.send("game:draw");
      expect(reply).toEqual({ ok: true });
      fresh = mover;
    }

    expect(bob.states.filter((s) => s.session.game).length).toBeGreaterThan(3);
    expectOnlyOwnCards(alice.states);
    expectOnlyOwnCards(bob.states);
    const bobText = JSON.stringify(bob.states);
    expect(bobText).not.toContain('"drawPile":');
    expect(bobText).not.toContain('"token":');
  });

  it("resumes the same seat and hand on a new connection", async () => {
    const { alice, bob, code, aliceJoin } = await twoPlayerRoom();
    await alice.send("room:start");
    await until(alice, (v) => v.session.game !== null);
    const hand = alice.latest().session.game!.hand.map((c) => c.id);
    alice.socket.disconnect();

    const again = await client();
    const resumed = await again.send("room:resume", { code: code.toLowerCase(), token: aliceJoin.token });
    expect(resumed).toEqual({ ok: true, code, playerId: aliceJoin.playerId });
    // The state is sent before the acknowledgement, so it has already arrived.
    const view = again.latest();
    expect(view.you).toBe(aliceJoin.playerId);
    expect(view.members.map((m) => m.name)).toEqual(["Alice", "Bob"]);
    expect(new Set(view.session.game!.hand.map((c) => c.id))).toEqual(new Set(hand));
    expect(bob.latest().members[0]!.connected).toBe(true);
  });

  it("lets a bot cover a disconnected player's turn", async () => {
    const { alice, bob } = await twoPlayerRoom();
    await alice.send("room:start");
    await until(bob, (v) => v.session.game !== null);
    const game = bob.latest().session.game!;
    const aliceId = alice.latest().you;
    const [leaver, watcher] = game.turnPlayerId === aliceId ? [alice, bob] : [bob, alice];
    const leaverId = leaver.latest().you;

    leaver.socket.disconnect();
    const marked = await until(watcher, (v) => v.members.find((m) => m.id === leaverId)?.connected === false);
    expect(marked.session.game!.turnPlayerId).toBe(leaverId);
    const covered = await until(watcher, (v) => v.session.game!.turnSeq > game.turnSeq);
    expect(covered.session.game!.turnSeq).toBeGreaterThan(game.turnSeq);
  });

  it("delivers chat live and as history to newcomers", async () => {
    const { alice, bob, code } = await twoPlayerRoom();
    const received = waitFor<ChatMessage>(bob.socket, "chat:message");
    expect((await alice.send("chat:send", { text: "Good luck!" })).ok).toBe(true);
    expect((await received).text).toBe("Good luck!");

    const carol = await client();
    const history = waitFor<ChatMessage[]>(carol.socket, "chat:history");
    await carol.send("room:join", { code, name: "Carol" });
    expect((await history).map((m) => [m.name, m.text])).toEqual([["Alice", "Good luck!"]]);
  });

  it("updates everyone when a player leaves", async () => {
    const { alice, bob } = await twoPlayerRoom();
    const gone = until(alice, (v) => v.members.length === 1);
    expect((await bob.send("room:leave")).ok).toBe(true);
    expect((await gone).members.map((m) => m.name)).toEqual(["Alice"]);
    expect(await bob.send("game:draw")).toEqual({ ok: false, error: "not_in_room" });
  });
});

describe("avatar editing over sockets (1.2)", () => {
  const NEW = { ...DEFAULT_AVATAR, background: "lilac", hairColor: "rose", extra: "beanie" };
  const avatarOf = (view: RoomView, id: string) => view.members.find((m) => m.id === id)!.avatar;

  it("a save mid-game reaches the other player at once and survives reconnecting", async () => {
    const { alice, bob, code, aliceJoin } = await twoPlayerRoom();
    await alice.send("room:start");
    await until(bob, (v) => v.session.game !== null);
    const deadline = bob.latest().session.turnDeadline;

    const seen = until(bob, (v) => avatarOf(v, aliceJoin.playerId!).extra === "beanie");
    expect((await alice.send("room:profile", { avatar: NEW })).ok).toBe(true);
    const view = await seen;
    expect(avatarOf(view, aliceJoin.playerId!)).toMatchObject(NEW);
    expect(view.session.turnDeadline).toBe(deadline);

    // Alice reconnects on a new socket: her saved avatar is what everyone gets.
    alice.socket.disconnect();
    const again = await client();
    expect((await again.send("room:resume", { code, token: aliceJoin.token })).ok).toBe(true);
    expect(avatarOf(again.latest(), aliceJoin.playerId!)).toMatchObject(NEW);
    expect(avatarOf(bob.latest(), aliceJoin.playerId!)).toMatchObject(NEW);
  });

  it("only changes the sender's own avatar; a socket with no seat is refused", async () => {
    const { alice, bob, aliceJoin, bobJoin } = await twoPlayerRoom();
    const bobBefore = avatarOf(alice.latest(), bobJoin.playerId!);
    const changed = until(bob, (v) => avatarOf(v, aliceJoin.playerId!).extra === "beanie");
    expect((await alice.send("room:profile", { avatar: NEW, playerId: bobJoin.playerId })).ok).toBe(true);
    const view = await changed;
    expect(avatarOf(view, bobJoin.playerId!)).toEqual(bobBefore);

    const stranger = await client();
    expect(await stranger.send("room:profile", { avatar: NEW })).toEqual({ ok: false, error: "not_in_room" });
  });
});
