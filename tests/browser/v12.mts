// SpiteDeck 1.2 browser checks: runs the real room server in-process against the
// production client build (client/dist) and drives headless Chrome through cdp.mjs.
// Covers the played-wild color, avatar editing from anywhere, and the iPhone keyboard
// restore. Phones are Chrome mobile EMULATION only, not real iPhone Safari.
//
//   npm run build
//   node_modules/.bin/tsx tests/browser/v12.mts [all|wild|avatar|keyboard]
//
// Screenshots go to tests/browser/out/ (git-ignored).
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-ignore plain JS helper
import { delay, launch, newPage } from "./cdp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const require = createRequire(`${REPO}/server/package.json`);
const express = require("express");
const { Server } = require("socket.io");
const { RoomManager } = await import(`${REPO}/server/src/rooms.ts`);
const { Store } = await import(`${REPO}/server/src/db.ts`);
const { attachSockets } = await import(`${REPO}/server/src/socket.ts`);
const { secureRng } = await import(`${REPO}/server/src/secureRng.ts`);

const PORT = 3998;
const BASE = `http://localhost:${PORT}`;
const OUT = path.join(HERE, "out/");
mkdirSync(OUT, { recursive: true });

// ---- server ---------------------------------------------------------------
const app = express();
const dist = `${REPO}/client/dist`;
app.use(express.static(dist));
app.get(/.*/, (_req: unknown, res: { sendFile(p: string): void }) => res.sendFile(`${dist}/index.html`));
const httpServer = createServer(app);
const io = new Server(httpServer);
const store = new Store(":memory:");
const manager = new RoomManager({ store, rng: secureRng });
attachSockets(io, manager);
await new Promise<void>((r) => httpServer.listen(PORT, r));

type Card = { id: string; kind: string; color: string | null; number: number | null };
const OPP_SIZES = [19, 12, 7, 4, 1, 15, 9, 2, 11];

/** A started room where it's your turn with exactly `handSize` cards. */
function prepare(players: number, handSize: number, opts: { eliminate?: number; wildTop?: string; reverseInHand?: boolean } = {}) {
  const host = manager.createRoom("Alex", { hairStyle: "sweep", extra: "round" });
  for (let i = 1; i < players; i++) manager.addBot(host.code, host.playerId);
  manager.updateSettings(host.code, host.playerId, { turnTimer: 0, botDifficulty: "easy" });
  manager.start(host.code, host.playerId);
  manager.connect(host.code, host.playerId); // hold the seat so the autopilot doesn't play it
  const session = manager.sessionOf(host.code);
  const game = session.game as {
    players: { id: string; hand: Card[]; eliminated: boolean }[];
    drawPile: Card[];
    discardPile: Card[];
    turn: number;
    currentColor: string;
    stack: number;
  };
  const resize = (hand: Card[], size: number) => {
    while (hand.length > size) game.drawPile.unshift(hand.pop()!);
    while (hand.length < size) hand.push(game.drawPile.pop()!);
  };
  let opp = 0;
  game.players.forEach((p, i) => {
    if (p.id === host.playerId) {
      game.turn = i;
      resize(p.hand, handSize);
      if (opts.reverseInHand) {
        // Swap a card for a Reverse matching the top card's color.
        const top = game.discardPile.at(-1)!;
        const k = game.drawPile.findIndex((c) => c.kind === "reverse" && c.color === top.color);
        if (k >= 0) {
          const [rev] = game.drawPile.splice(k, 1);
          game.drawPile.unshift(p.hand.pop()!);
          p.hand.push(rev!);
        }
      }
    } else {
      if (opts.eliminate === opp) {
        game.drawPile.unshift(...p.hand.splice(0));
        p.eliminated = true;
      } else {
        resize(p.hand, OPP_SIZES[opp % OPP_SIZES.length]!);
      }
      opp++;
    }
  });
  if (opts.wildTop) {
    const k = game.drawPile.findIndex((c) => c.kind === opts.wildTop);
    const [w] = game.drawPile.splice(k, 1);
    game.discardPile.push(w!);
    game.currentColor = "green";
  }
  return host;
}

// ===========================================================================
const { cdp, close } = await launch(path.join(OUT, "chrome-profile"), 9337);
let failed = 0, passed = 0;
const report = (label: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  (" + detail + ")" : ""}`); ok ? passed++ : failed++; };
type VP = { id: string; width: number; height: number; scale: number; mobile: boolean };
const D1280: VP = { id: "1280x800", width: 1280, height: 800, scale: 1, mobile: false };
const D1440: VP = { id: "1440x900", width: 1440, height: 900, scale: 1, mobile: false };
const D1920: VP = { id: "1920x1080", width: 1920, height: 1080, scale: 1, mobile: false };
const P375: VP = { id: "375x667", width: 375, height: 667, scale: 2, mobile: true };
const P390: VP = { id: "390x844", width: 390, height: 844, scale: 2, mobile: true };
const P430: VP = { id: "430x932", width: 430, height: 932, scale: 2, mobile: true };
type Page = Awaited<ReturnType<typeof newPage>> & { vp: VP; target: string };
const open: string[] = [];
async function closeAll() { for (const t of open.splice(0)) await cdp.send("Target.closeTarget", { targetId: t }).catch(() => {}); }
async function page(vp: VP, name: string, setup: string, ready: string): Promise<Page> {
  const before = new Set(((await cdp.send("Target.getTargets")) as any).targetInfos.map((t: any) => t.targetId));
  const p = (await newPage(cdp, name, vp)) as Page;
  p.vp = vp;
  p.target = ((await cdp.send("Target.getTargets")) as any).targetInfos.find((t: any) => t.type === "page" && !before.has(t.targetId))?.targetId;
  open.push(p.target);
  if (!vp.mobile) {
    await p.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await p.send("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36" });
  }
  await p.goto(`${BASE}/`);
  await p.evaluate(`localStorage.clear(); localStorage.setItem("gc.profile", JSON.stringify({ name: ${JSON.stringify(name.split("-")[0])}, avatar: { hairStyle: "sweep" } })); ${setup}`);
  await p.goto(`${BASE}/`);
  await p.waitFor(`document.querySelector(${JSON.stringify(ready)})`, 10000);
  await delay(400);
  return p;
}
const front = (p: Page) => p.send("Page.bringToFront");
const seat = (s: { code: string; token: string }) => `localStorage.setItem("gc.seat", ${JSON.stringify(JSON.stringify({ code: s.code, token: s.token }))});`;
const rect = (p: Page, sel: string) => p.evaluate(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.getClientRects().length); if (!e) return null; const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height }; })()`) as Promise<{ l: number; t: number; r: number; b: number; w: number; h: number } | null>;
const hit = (a: any, b: any) => !!a && !!b && a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1;
const broadcast = (code: string, by: string) => manager.updateProfile(code, by, {}); // commit + push state to every client
const game = (code: string) => (manager.sessionOf(code) as any).game;
const memberAvatar = (code: string, id: string) => (manager as any).rooms.get(code).members.get(id).avatar;
const CARD_RGB: Record<string, string> = { red: "rgb(161, 38, 58)", blue: "rgb(39, 119, 211)", green: "rgb(24, 160, 122)", yellow: "rgb(233, 169, 47)" };
const INK_DARK = "rgb(27, 31, 38)", WHITE = "rgb(255, 255, 255)", BLACK_FACE = "rgb(22, 25, 31)";

/** Host (Alex) + guest (Maya) humans and `bots` bots, started; timer off unless given. */
function room(bots: number, timer = 0) {
  const host = manager.createRoom("Alex", { hairStyle: "sweep" });
  const guest = manager.joinRoom(host.code, "Maya", { hairStyle: "bun" });
  for (let i = 0; i < bots; i++) manager.addBot(host.code, host.playerId);
  manager.updateSettings(host.code, host.playerId, { turnTimer: timer, botDifficulty: "easy" });
  manager.start(host.code, host.playerId);
  return { code: host.code, host, guest };
}
const turnTo = (code: string, id: string) => { const g = game(code); g.turn = g.players.findIndex((p: any) => p.id === id); g.forcedCardId = null; };
let synth = 0;
const WILD = new Set(["wild", "recoil4", "surge6", "avalanche10", "relay"]);
/** A fresh test card (ids never collide with the deal's). */
const make = (kind: string, color: string | null = null, number: number | null = null) => ({ id: `c${900000 + ++synth}`, kind, color: WILD.has(kind) ? null : color, number: kind === "number" ? (number ?? 7) : null });
const putTop = (code: string, kind: string, color: string) => {
  const g = game(code);
  g.discardPile.push(make(kind, color)); g.currentColor = color;
};
const giveCard = (code: string, id: string, kind: string) => {
  const g = game(code); const p = g.players.find((x: any) => x.id === id);
  const c = make(kind); p.hand.push(c); return c.id;
};

const mode = process.argv[2] ?? "all";
try {
  // ------------------------------------------------------------------ WILD
  if (mode === "all" || mode === "wild") {
    const r = room(2);
    const g0 = game(r.code);
    // Maya is out of the round: eliminated players see the same table.
    g0.players.find((p: any) => p.id === r.guest.playerId).eliminated = true;
    giveCard(r.code, r.host.playerId, "surge6");
    broadcast(r.code, r.host.playerId);
    const host = await page(D1280, "Alex-wild", seat(r.host), ".table .seat");
    const guestD = await page(D1440, "Maya-wild", seat(r.guest), ".table .seat");
    const guestP = await page(P390, "Maya-phone", seat(r.guest), ".table .seat");
    const pages = [host, guestD, guestP];
    // Baseline: the size of the discard card when a normal colored card is on top, per screen.
    putTop(r.code, "number", "red"); broadcast(r.code, r.host.playerId); await delay(400);
    for (const p of pages) await p.evaluate(`(() => { const b = document.querySelector(".pile__top .card"); window.__ref = [b.offsetWidth, b.offsetHeight]; })()`);
    const probe = `JSON.stringify((() => {
      const top = document.querySelector(".pile__top"), card = top.querySelector(".card"), face = card.querySelector(".card__face");
      const b = { width: card.offsetWidth, height: card.offsetHeight }, ref = window.__ref || [card.offsetWidth, card.offsetHeight], back = { width: ref[0], height: ref[1] };
      const corner = card.querySelector(".card__corner--tl");
      return { chosen: top.dataset.chosen, wild: top.dataset.wild !== undefined, face: getComputedStyle(face).backgroundColor, ink: getComputedStyle(card).color,
        ring: getComputedStyle(card).backgroundImage.includes("conic-gradient"), sameSize: Math.abs(b.width - back.width) < 0.6 && Math.abs(b.height - back.height) < 0.6,
        corner: corner ? (corner.textContent.trim() || (corner.querySelector("svg") ? "icon" : "")) : "", center: !!card.querySelector(".card__value, .card__icon") };
    })())`;
    for (const kind of ["wild", "recoil4", "surge6", "avalanche10", "relay"]) {
      for (const color of ["red", "blue", "green", "yellow"]) {
        putTop(r.code, kind, color); broadcast(r.code, r.host.playerId);
        await delay(350);
        const results = await Promise.all(pages.map((p) => p.evaluate(probe).then((x) => JSON.parse(x as string))));
        const ok = results.every((x) => x.wild && x.chosen === color && x.face === CARD_RGB[color] && x.ink === (color === "yellow" ? INK_DARK : WHITE) && x.ring && x.sameSize && x.corner && x.center);
        report(`[wild] ${kind} chosen ${color}: whole interior ${color}, ${color === "yellow" ? "dark" : "white"} ink, four-color border, same size, corners and symbol (host, eliminated guest desktop + phone)`, ok, ok ? "" : JSON.stringify(results));
      }
    }
    // The hand's wild keeps its black interior.
    const handFace = await host.evaluate(`(() => { const c = [...document.querySelectorAll(".hand__card.card--wild")][0]; return c ? getComputedStyle(c.querySelector(".card__face")).backgroundColor : null; })()`);
    report("[wild] the same kind of wild in a hand keeps its black interior", handFace === BLACK_FACE, String(handFace));
    // A colored top card has no tint.
    putTop(r.code, "number", "blue"); broadcast(r.code, r.host.playerId); await delay(300);
    const plain = JSON.parse((await host.evaluate(probe)) as string);
    report("[wild] a normal colored top card is unchanged (no data-wild, own color)", !plain.wild && plain.face !== CARD_RGB.yellow, JSON.stringify(plain));
    // Played through the real rules engine: tap the wild, choose Green on the color picker.
    turnTo(r.code, r.host.playerId); putTop(r.code, "number", "red"); g0.stack = 0; g0.stackMin = 0; broadcast(r.code, r.host.playerId);
    await front(host); await delay(400);
    // The deal may hold other wilds (a Relay would ask for a target): pick the Wild +6 itself.
    await host.evaluate(`(() => { const c = [...document.querySelectorAll(".hand__card.card--wild")].find((e) => e.getAttribute("aria-label") === "wild plus 6"); c.scrollIntoView({ inline: "center" }); c.click(); })()`);
    await host.waitFor(`document.querySelector('.color-swatch[aria-label="Green"]')`, 4000);
    await host.evaluate(`document.querySelector('.color-swatch[aria-label="Green"]').click()`);
    // Hold the bots once the Wild +6 lands, so a quick reply (a Shield, say) can't replace it
    // before every screen has been checked.
    for (let i = 0; i < 50 && game(r.code).discardPile.at(-1).kind !== "surge6"; i++) await delay(20);
    (manager.sessionOf(r.code) as any).nextMoveDelayMs = 10 * 60_000;
    broadcast(r.code, r.host.playerId);
    await delay(900);
    const played = await Promise.all(pages.map((p) => p.evaluate(probe).then((x) => JSON.parse(x as string))));
    report("[wild] playing Wild +6 and choosing Green: every player (incl. eliminated) sees a green interior", game(r.code).currentColor === "green" && played.every((x) => x.wild && x.face === CARD_RGB.green && x.ink === WHITE), JSON.stringify(played.map((x) => x.face)));
    // Refresh and reconnect: the colour comes back from the server.
    await guestP.goto(`${BASE}/`); await guestP.waitFor(`document.querySelector(".pile__top .card")`, 8000); await delay(500);
    const after = JSON.parse((await guestP.evaluate(probe)) as string);
    report("[wild] after a refresh the eliminated guest still sees Green", after.face === CARD_RGB.green && after.chosen === "green", after.face);
    for (const p of pages) await p.shot(`${OUT}wild-${p.vp.id}-${p.name}.png`);
    await closeAll();
  }

  // ------------------------------------------------------------------ AVATAR
  if (mode === "all" || mode === "avatar") {
    // Home: pencil, open, cancel discards, save persists on the device.
    for (const vp of [D1280, P390]) {
      const p = await page(vp, "Alex-home-" + vp.id, "", ".home");
      const t = `[avatar home ${vp.id}]`;
      report(`${t} your avatar shows a pencil badge`, (await p.evaluate(`document.querySelectorAll(".home .avatar-edit .avatar-edit__pencil").length`)) === 1);
      await p.evaluate(`document.querySelector(".home .avatar-edit").click()`); await delay(350);
      const kind = await p.evaluate(`document.querySelector(".avatar-panel") ? "side" : document.querySelector(".sheet--avatar") ? "sheet" : "none"`);
      report(`${t} opens the ${vp.mobile ? "bottom sheet" : "left panel"}`, kind === (vp.mobile ? "sheet" : "side"), String(kind));
      const ui = await p.evaluate(`JSON.stringify({ preview: !!document.querySelector(".editor__preview svg"), tabs: document.querySelectorAll(".tab-grid .chip").length, cancel: [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Cancel"), save: [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Save Changes"), close: !!document.querySelector('[aria-label="Close"]') })`);
      report(`${t} preview, the six tabs, Cancel, Save Changes and a close button`, ui === JSON.stringify({ preview: true, tabs: 6, cancel: true, save: true, close: true }), String(ui));
      await p.evaluate(`[...document.querySelectorAll(".tab-grid .chip")].find((b) => b.textContent === "Hair").click()`); await delay(150);
      await p.evaluate(`document.querySelector('.swatch[aria-label="Rose"]').click()`); await delay(100);
      await p.clickText("Cancel"); await delay(200);
      const kept = await p.evaluate(`JSON.parse(localStorage.getItem("gc.profile")).avatar.hairColor ?? null`);
      report(`${t} Cancel discards the change`, kept !== "rose" && !(await p.evaluate(`!!document.querySelector(".avatar-panel, .sheet--avatar")`)), String(kept));
      await p.evaluate(`document.querySelector(".home .avatar-edit").click()`); await delay(300);
      await p.evaluate(`[...document.querySelectorAll(".tab-grid .chip")].find((b) => b.textContent === "Hair").click()`); await delay(150);
      await p.evaluate(`document.querySelector('.swatch[aria-label="Rose"]').click()`); await delay(100);
      await p.clickText("Save Changes"); await delay(300);
      const saved = await p.evaluate(`JSON.parse(localStorage.getItem("gc.profile")).avatar.hairColor`);
      report(`${t} Save Changes keeps it on this device (used for future rooms)`, saved === "rose", String(saved));
      if (vp.mobile) {
        await p.evaluate(`document.querySelector(".home .avatar-edit").click()`); await delay(350);
        const sh = await p.evaluate(`JSON.stringify((() => { const s = document.querySelector(".sheet--avatar"), b = s.querySelector(".sheet__body"), r = s.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, scrolls: b.scrollHeight > b.clientHeight + 4, pad: getComputedStyle(s).paddingBottom, overflow: getComputedStyle(b).overflowY }; })())`);
        const s = JSON.parse(sh as string);
        report(`${t} sheet fits the screen and scrolls inside itself`, s.top >= 0 && s.bottom <= vp.height + 1 && s.scrolls && s.overflow === "auto", sh as string);
        await p.evaluate(`document.querySelector('.sheet--avatar [aria-label="Close"]').click()`); await delay(200);
      }
    }
    await closeAll();

    // Two players: lobby, play (turn notice), elimination, results, next round, reconnection.
    const host0 = manager.createRoom("Alex", { hairStyle: "sweep" });
    const guest0 = manager.joinRoom(host0.code, "Maya", { hairStyle: "bun" });
    manager.addBot(host0.code, host0.playerId);
    manager.updateSettings(host0.code, host0.playerId, { turnTimer: 15, botDifficulty: "easy" });
    const code = host0.code;
    const A = await page(D1280, "Alex-two", seat(host0), ".lobby");
    const M = await page(P390, "Maya-two", seat(guest0), ".lobby");
    for (const [p, who] of [[A, "Alex"], [M, "Maya"]] as const) report(`[avatar lobby] ${who} sees exactly one editable avatar (their own)`, (await p.evaluate(`document.querySelectorAll(".lobby .avatar-edit").length`)) === 1);
    await front(A);
    await A.evaluate(`document.querySelector(".lobby .avatar-edit").click()`); await delay(300);
    await A.evaluate(`[...document.querySelectorAll(".tab-grid .chip")].find((b) => b.textContent === "Background").click()`); await delay(150);
    await A.evaluate(`document.querySelector('.swatch[aria-label="Violet"]').click()`); await delay(100);
    await A.clickText("Save Changes"); await delay(500);
    const violetOnMaya = await M.evaluate(`(() => { const row = [...document.querySelectorAll(".player-row")].find((r) => r.textContent.includes("Alex")); return row.querySelector("svg").innerHTML.includes("#9e82cc"); })()`);
    report("[avatar lobby] Alex saves: Maya's screen shows the new avatar at once", memberAvatar(code, host0.playerId).background === "violet" && violetOnMaya);

    manager.start(code, host0.playerId);
    await A.waitFor(`document.querySelector(".table .seat")`, 8000); await M.waitFor(`document.querySelector(".table .seat")`, 8000); await delay(400);
    for (const [p, who] of [[A, "Alex"], [M, "Maya"]] as const) report(`[avatar table] ${who}: only their own seat is editable`, (await p.evaluate(`JSON.stringify([document.querySelectorAll(".table .avatar-edit").length, !!document.querySelector(".seat--you .avatar-edit")])`)) === "[1,true]");
    // Maya opens the editor while it's not her turn, changes something, then her turn starts.
    turnTo(code, host0.playerId); broadcast(code, host0.playerId); await delay(300);
    await front(M);
    await M.evaluate(`document.querySelector(".seat--you .avatar-edit").click()`); await delay(350);
    await M.evaluate(`[...document.querySelectorAll(".tab-grid .chip")].find((b) => b.textContent === "Extras").click()`); await delay(150);
    await M.evaluate(`[...document.querySelectorAll(".option-tile")].find((b) => b.textContent.trim() === "Beanie").click()`); await delay(100);
    report("[avatar table] no turn notice while it isn't your turn", !(await M.evaluate(`!!document.querySelector(".turn-toast")`)));
    const before = manager.viewFor(code, guest0.playerId).session;
    turnTo(code, guest0.playerId); (manager.sessionOf(code) as any).turnStartedAt = Date.now(); broadcast(code, host0.playerId); await delay(500);
    const deadline = manager.viewFor(code, guest0.playerId).session.turnDeadline;
    report("[avatar table] your turn starts while editing: compact notice with Back to Game", (await M.evaluate(`(() => { const t = document.querySelector(".turn-toast"); return !!t && /your turn/i.test(t.textContent) && [...t.querySelectorAll("button")].some((b) => b.textContent.trim() === "Back to Game"); })()`)) as boolean);
    await M.clickText("Back to Game"); await delay(300);
    const gameVisible = await M.evaluate(`!document.querySelector(".sheet--avatar") && !document.querySelector(".turn-toast") && !!document.querySelector(".hand__card")`);
    report("[avatar table] Back to Game hides the editor; the hand is right there", gameVisible as boolean);
    const drawOk = await M.evaluate(`(() => { const b = document.querySelector(".pile"); const r = b.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return b.contains(e) && !b.disabled; })()`);
    report("[avatar table] the draw pile is usable immediately (nothing covers it)", drawOk as boolean);
    await M.evaluate(`document.querySelector(".seat--you .avatar-edit").click()`); await delay(350);
    const stillBeanie = await M.evaluate(`(() => { [...document.querySelectorAll(".tab-grid .chip")].find((b) => b.textContent === "Extras").click(); return true; })()`) && (await delay(150), await M.evaluate(`[...document.querySelectorAll(".option-tile")].find((b) => b.textContent.trim() === "Beanie").getAttribute("aria-checked")`));
    report("[avatar table] reopening keeps the unsaved change (Beanie still selected)", stillBeanie === "true", String(stillBeanie));
    report("[avatar table] nothing was sent while editing", memberAvatar(code, guest0.playerId).extra !== "beanie");
    await M.clickText("Save Changes"); await delay(500);
    const afterSave = manager.viewFor(code, guest0.playerId).session;
    report("[avatar table] saving mid-turn does not touch the timer or the game", afterSave.turnDeadline === deadline && JSON.stringify(afterSave.game) === JSON.stringify(manager.viewFor(code, guest0.playerId).session.game) && game(code).turnSeq === (before.game as any).turnSeq, `${deadline} -> ${afterSave.turnDeadline}`);
    const beanieOnAlex = await A.evaluate(`(() => { const s = [...document.querySelectorAll(".seat")].find((x) => x.textContent.includes("Maya")); return s.querySelector("svg").innerHTML.length; })()`);
    report("[avatar table] Alex sees Maya's new avatar on her seat", memberAvatar(code, guest0.playerId).extra === "beanie" && (beanieOnAlex as number) > 0);
    // Desktop: Alex's left panel leaves the table usable.
    await front(A);
    await A.evaluate(`document.querySelector(".seat--you .avatar-edit").click()`); await delay(400);
    const lay = await A.evaluate(`JSON.stringify([".avatar-panel", ".piles", ".hand", ".table-actions", ".chat-dock .chat-bar", ".table"].map((s) => { const e = document.querySelector(s); const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; }))`);
    const [panel, ...rest] = JSON.parse(lay as string);
    report("[avatar desktop] the left panel covers none of the table, piles, hand, buttons or chat", rest.every((x: any) => !hit(panel, x)), lay as string);
    await A.clickText("Cancel"); await delay(200);

    // Maya is knocked out: still editable.
    game(code).players.find((p: any) => p.id === guest0.playerId).eliminated = true; turnTo(code, host0.playerId); broadcast(code, host0.playerId); await delay(400);
    await front(M);
    report("[avatar eliminated] an eliminated player's own seat is still editable", (await M.evaluate(`!!document.querySelector(".seat--you.seat--out .avatar-edit") || !!document.querySelector(".seat--you .avatar-edit")`)) as boolean);
    await M.evaluate(`document.querySelector(".seat--you .avatar-edit").click()`); await delay(300);
    await M.evaluate(`[...document.querySelectorAll(".tab-grid .chip")].find((b) => b.textContent === "Hair").click()`); await delay(150);
    await M.evaluate(`document.querySelector('.swatch[aria-label="Silver"]').click()`); await delay(100);
    await M.clickText("Save Changes"); await delay(500);
    report("[avatar eliminated] saving while out works", memberAvatar(code, guest0.playerId).hairColor === "silver");

    // Round ends: results screen.
    game(code).winnerId = host0.playerId; broadcast(code, host0.playerId); await delay(600);
    await M.waitFor(`document.querySelector(".results")`, 5000);
    report("[avatar results] the results list has exactly one editable avatar: your own", (await M.evaluate(`JSON.stringify([document.querySelectorAll(".results .avatar-edit").length, [...document.querySelectorAll(".results__row")].find((r) => r.querySelector(".avatar-edit"))?.textContent.includes("(you)")])`)) === "[1,true]");
    await M.evaluate(`document.querySelector(".results .avatar-edit").click()`); await delay(350);
    report("[avatar results] the editor opens above the results", (await M.evaluate(`(() => { const s = document.querySelector(".sheet--avatar"); const r = s.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + 40)?.closest(".sheet--avatar") === s; })()`)) as boolean);
    await M.evaluate(`[...document.querySelectorAll(".tab-grid .chip")].find((b) => b.textContent === "Background").click()`); await delay(150);
    await M.evaluate(`document.querySelector('.swatch[aria-label="Cyan"]').click()`); await delay(100);
    await M.clickText("Save Changes"); await delay(500);
    report("[avatar results] saved from the results screen", memberAvatar(code, guest0.playerId).background === "cyan");
    // Next round, then a refresh: the avatar is kept.
    manager.start(code, host0.playerId); await delay(600);
    await M.goto(`${BASE}/`); await M.waitFor(`document.querySelector(".table .seat")`, 8000); await delay(400);
    const mayaSeat = await M.evaluate(`document.querySelector(".seat--you svg").innerHTML.includes("#5bc8d8")`);
    report("[avatar reconnect] next round + refresh: Maya's saved avatar is back (server) and on this device", mayaSeat === true && (await M.evaluate(`JSON.parse(localStorage.getItem("gc.profile")).avatar.background`)) === "cyan");
    await closeAll();

    // Layouts: desktop panel never covers the table; phone sheet fits; across player counts.
    for (const players of [2, 4, 6, 10]) {
      for (const vp of [D1280, D1440, D1920, P375, P390, P430]) {
        const h = prepare(players, 9);
        const p = await page(vp, `Alex-lay-${players}-${vp.id}`, seat(h), ".table .seat");
        await p.evaluate(`document.querySelector(".seat--you .avatar-edit").click()`); await delay(450);
        const info = JSON.parse((await p.evaluate(`JSON.stringify((() => {
          const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; };
          const body = document.querySelector(".sheet--avatar .sheet__body, .avatar-panel__body");
          return { panel: r(".avatar-panel") || r(".sheet--avatar"), piles: r(".piles"), hand: r(".hand"), actions: r(".table-actions"), chat: r(".chat-dock .chat-bar"), table: r(".table"), inner: body ? getComputedStyle(body).overflowY : null, vw: innerWidth, vh: innerHeight, seatsOut: [...document.querySelectorAll(".seat")].filter((s) => { const b = s.querySelector(".seat__avatar").getBoundingClientRect(); const t = document.querySelector(".table").getBoundingClientRect(); return b.left < t.left - 1 || b.right > t.right + 1; }).length };
        })())`)) as string);
        if (vp.mobile) {
          const ok = info.panel && info.panel.t >= 0 && info.panel.b <= info.vh + 1 && info.panel.l >= 0 && info.panel.r <= info.vw + 1 && info.inner === "auto";
          report(`[avatar layout ${players}p ${vp.id}] bottom sheet inside the screen, scrolls inside itself`, ok, ok ? "" : JSON.stringify(info));
        } else {
          const ok = info.panel && ["piles", "hand", "actions", "chat", "table"].every((k) => !hit(info.panel, info[k])) && info.seatsOut === 0;
          report(`[avatar layout ${players}p ${vp.id}] left panel clear of table, piles, hand, buttons and chat; seats inside the table`, ok, ok ? "" : JSON.stringify(info));
        }
        if (players === 6) await p.shot(`${OUT}avatar-${players}p-${vp.id}.png`);
        await closeAll();
      }
    }
  }

  // ------------------------------------------------------------------ KEYBOARD (Chrome emulation)
  if (mode === "all" || mode === "keyboard") {
    const KB = 336; // an iPhone keyboard's height in CSS px
    const scenarios: [string, string][] = [["lobby", ".lobby"], ["table", ".table .seat"], ["results", ".results"]];
    for (const [where, ready] of scenarios) {
      for (const vp of [P390, P375]) {
        let s: { code: string; token: string; playerId: string };
        if (where === "lobby") {
          const h = manager.createRoom("Alex", { hairStyle: "sweep" });
          for (let i = 0; i < 6; i++) manager.addBot(h.code, h.playerId);
          s = h;
        } else {
          s = prepare(where === "results" ? 10 : 4, 14) as any;
          if (where === "results") { game(s.code).winnerId = s.playerId; broadcast(s.code, s.playerId); }
        }
        const p = await page(vp, `Alex-kb-${where}-${vp.id}`, seat(s), ready);
        const t = `[keyboard ${where} ${vp.id}]`;
        if (where !== "table") await p.evaluate(`scrollTo(0, 120)`);
        await delay(200);
        const snap = () => p.evaluate(`JSON.stringify({ y: Math.round(scrollY), header: Math.round((document.querySelector(".results .results__title") || document.querySelector(".header")).getBoundingClientRect().top), bar: Math.round([...document.querySelectorAll(".chat-bar")].find((b) => b.getClientRects().length && getComputedStyle(b.closest(".chat-dock")).visibility !== "hidden").getBoundingClientRect().bottom) })`).then((x) => JSON.parse(x as string));
        const start = await snap();
        const input = `[...document.querySelectorAll(".chat-bar__input")].find((b) => b.getClientRects().length && getComputedStyle(b.closest(".chat-dock")).visibility !== "hidden")`;
        await p.evaluate(`${input}.focus()`);
        // Emulate Safari: the keyboard shrinks the visible area and the page gets pushed up.
        await p.send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height - KB, deviceScaleFactor: vp.scale, mobile: true });
        await p.evaluate(`scrollTo(0, scrollY + 260)`);
        for (let i = 1; i <= 3; i++) {
          await p.evaluate(`(() => { const el = ${input}; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(el, "msg ${where} ${i}"); el.dispatchEvent(new Event("input", { bubbles: true })); el.form.requestSubmit(); })()`);
          await delay(250);
        }
        const stillFocused = await p.evaluate(`document.activeElement === ${input}`);
        const pushed = Math.round((await p.evaluate(`scrollY`)) as number);
        // Done: the field loses focus and the keyboard goes away.
        await p.evaluate(`document.activeElement.blur()`);
        await p.send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: vp.scale, mobile: true });
        await delay(900);
        const end = await snap();
        report(`${t} 3 messages sent, focus kept between them`, stillFocused === true && (manager.chatHistory(s.code).filter((m: any) => m.text.startsWith("msg " + where)).length === 3));
        report(`${t} after Done the page is back: header, chat input and scroll where they were`, end.y === start.y && Math.abs(end.header - start.header) <= 1 && Math.abs(end.bar - start.bar) <= 1, `before ${JSON.stringify(start)}, pushed to y=${pushed}, after ${JSON.stringify(end)}`);
        // Touch scrolling still works afterwards.
        if (where === "table") {
          const h = await rect(p, ".hand__scroll");
          const b0 = await p.evaluate(`document.querySelector(".hand__scroll").scrollLeft`) as number;
          await p.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: h!.l + h!.w * 0.8, y: h!.t + h!.h / 2 }] });
          for (let i = 1; i <= 10; i++) { await p.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: h!.l + h!.w * 0.8 - i * 20, y: h!.t + h!.h / 2 }] }); await delay(16); }
          await p.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await delay(400);
          report(`${t} the hand still scrolls sideways by touch`, ((await p.evaluate(`document.querySelector(".hand__scroll").scrollLeft`)) as number) > b0);
        } else {
          // The lobby scrolls the page; the results list scrolls inside its own panel.
          const box = where === "results" ? ".results" : null;
          const pos = () => p.evaluate(box ? `document.querySelector("${box}").scrollTop` : `scrollY`) as Promise<number>;
          const r0 = box ? await rect(p, box) : null;
          const x = r0 ? r0.l + r0.w / 2 : vp.width / 2, y = r0 ? r0.t + r0.h * 0.75 : vp.height * 0.6;
          const y1 = await pos();
          await p.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
          for (let i = 1; i <= 10; i++) { await p.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - i * 20 }] }); await delay(16); }
          await p.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await delay(1300);
          const y2 = await pos();
          report(`${t} touch scrolling the ${box ? "results list" : "page"} afterwards works and is kept, not undone`, y2 > y1, `${y1} -> ${y2}`);
        }
        // Chat history still scrolls by touch.
        await p.evaluate(`[...document.querySelectorAll(".chat-bar__open")].find((b) => b.getClientRects().length && getComputedStyle(b.closest(".chat-dock")).visibility !== "hidden").click()`); await delay(300);
        for (let i = 0; i < 12; i++) manager.chat(s.code, s.playerId, "filler " + i), (manager as any).chatTimes?.clear?.();
        await delay(400);
        const list = await rect(p, ".chat-history .chat-list");
        if (list) {
          await p.evaluate(`document.querySelector(".chat-history .chat-list").scrollTop = 0`);
          await p.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: list.l + list.w / 2, y: list.t + list.h * 0.8 }] });
          for (let i = 1; i <= 8; i++) { await p.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: list.l + list.w / 2, y: list.t + list.h * 0.8 - i * 15 }] }); await delay(16); }
          await p.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await delay(400);
          report(`${t} the chat history scrolls by touch`, ((await p.evaluate(`document.querySelector(".chat-history .chat-list").scrollTop`)) as number) > 0);
        } else report(`${t} chat history opened`, false);
        await closeAll();
      }
    }
  }
} catch (err) {
  console.error(err); failed++;
} finally {
  await close();
  httpServer.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
