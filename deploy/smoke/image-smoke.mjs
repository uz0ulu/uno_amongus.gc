// Smoke test for a running production image (used by GitHub Actions before an
// image is published, and usable against the live site).
//   node deploy/smoke/image-smoke.mjs <url> play   <stateFile>   # multiplayer over WebSockets
//   node deploy/smoke/image-smoke.mjs <url> resume <stateFile>   # after a restart: same seat, hand, chat
import { readFileSync, writeFileSync } from "node:fs";
import { io } from "socket.io-client";

const [url, phase = "play", stateFile = "smoke-state.json"] = process.argv.slice(2);
if (!url) { console.error("usage: image-smoke.mjs <url> <play|resume> [stateFile]"); process.exit(2); }

let failed = 0;
const ok = (label, cond, detail = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
  if (!cond) failed++;
};
const wait = async (fn, ms = 8000) => {
  const t = Date.now();
  while (!fn()) { if (Date.now() - t > ms) return false; await new Promise((r) => setTimeout(r, 50)); }
  return true;
};
const client = async () => {
  const s = io(url, { transports: ["websocket"], forceNew: true, reconnection: false, timeout: 10000 });
  const c = { s, views: [], chats: [], history: null };
  s.on("room:state", (v) => c.views.push(v));
  s.on("chat:message", (m) => c.chats.push(m));
  s.on("chat:history", (h) => (c.history = h));
  await new Promise((resolve, reject) => { s.on("connect", resolve); s.on("connect_error", reject); });
  return c;
};
const last = (c) => c.views.at(-1);
const handIds = (c) => last(c).session.game.hand.map((x) => x.id).sort();

if (phase === "play") {
  const health = await fetch(new URL("/healthz", url)).then((r) => r.json()).catch(() => null);
  ok("health check", health?.ok === true);
  const page = await fetch(url).then((r) => r.text());
  ok("serves the SpiteDeck page", /<title>SpiteDeck<\/title>/.test(page));
  const icon = await fetch(new URL("/favicon.svg", url));
  ok("serves the favicon", icon.ok && (icon.headers.get("content-type") ?? "").includes("svg"));

  const a = await client(), b = await client();
  ok("WebSocket transport connects", a.s.io.engine.transport.name === "websocket");
  const created = await a.s.emitWithAck("room:create", { name: "Ada", avatar: { hairStyle: "bun" } });
  ok("create room", created.ok && /^[A-Z0-9]{6}$/.test(created.code), created.code);
  ok("new rooms default to the 10 s turn timer", await wait(() => last(a)?.session.settings.turnTimer === 10));
  const joined = await b.s.emitWithAck("room:join", { code: created.code, name: "Ben", avatar: { hairStyle: "sweep" } });
  ok("second player joins by code", joined.ok);
  ok("host sees the guest in real time", await wait(() => last(a)?.members.length === 2));
  ok("add a bot", (await a.s.emitWithAck("room:addBot", {})).ok);
  ok("the 30 s timer is refused", !(await a.s.emitWithAck("room:settings", { turnTimer: 30 })).ok);
  // Timer off for the test, so nothing moves while the container restarts.
  ok("turn timer can be switched off", (await a.s.emitWithAck("room:settings", { turnTimer: 0 })).ok);
  await b.s.emitWithAck("chat:send", { text: "lobby hello" });
  ok("start", (await a.s.emitWithAck("room:start", {})).ok);
  ok("both get their own 7-card hand", await wait(() => last(a)?.session.game?.hand.length === 7 && last(b)?.session.game?.hand.length === 7));
  const ga = last(a).session.game, gb = last(b).session.game;
  ok("no hand is sent to anyone else", !JSON.stringify(last(a)).includes(gb.hand[0].id) && !JSON.stringify(last(b)).includes(ga.hand[0].id));
  const turn = ga.turnPlayerId;
  const mover = turn === created.playerId ? a : turn === joined.playerId ? b : null;
  if (mover) {
    const other = mover === a ? b : a;
    const before = last(other).session.game.seats.find((x) => x.id === turn).cardCount;
    ok("current player draws one card", (await mover.s.emitWithAck("game:draw", {})).ok);
    ok("the other player sees it live", await wait(() => last(other).session.game.seats.find((x) => x.id === turn).cardCount === before + 1));
  } else {
    ok("the bot takes its turn on the server", await wait(() => last(a).session.game.turnSeq > ga.turnSeq));
  }
  await a.s.emitWithAck("chat:send", { text: "in-game hello" });
  ok("chat reaches the other player", await wait(() => b.chats.some((m) => m.text === "in-game hello")));
  ok("server refuses an invalid catch", !(await a.s.emitWithAck("game:catch", { targetId: joined.playerId })).ok);
  writeFileSync(stateFile, JSON.stringify({ code: created.code, b: joined, hand: handIds(b) }));
  a.s.disconnect(); b.s.disconnect();
} else {
  const st = JSON.parse(readFileSync(stateFile, "utf8"));
  const b = await client();
  const r = await b.s.emitWithAck("room:resume", { code: st.code, token: st.b.token });
  ok("after a restart, the saved seat resumes", r.ok, r.error ?? "");
  ok("same room, same hand", await wait(() => last(b)?.code === st.code && !!last(b).session.game) && JSON.stringify(handIds(b)) === JSON.stringify(st.hand));
  ok("chat history survived the restart", await wait(() => b.history !== null) && JSON.stringify(b.history.map((m) => m.text)) === JSON.stringify(["lobby hello", "in-game hello"]));
  b.s.disconnect();
}
console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exit(failed ? 1 : 0);
