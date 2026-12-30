// Shared browser-test harness: the real room server in-process, serving the production
// client build (client/dist), plus headless Chrome via cdp.mjs. Run `npm run build` first.
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-ignore plain JS helper
import { delay, launch, newPage } from "./cdp.mjs";

export { delay };

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const require = createRequire(`${REPO}/server/package.json`);
const express = require("express");
const { Server } = require("socket.io");
const { RoomManager } = await import(`${REPO}/server/src/rooms.ts`);
const { Store } = await import(`${REPO}/server/src/db.ts`);
const { attachSockets } = await import(`${REPO}/server/src/socket.ts`);
const { secureRng } = await import(`${REPO}/server/src/secureRng.ts`);

export type VP = { id: string; width: number; height: number; scale: number; mobile: boolean };
export const VIEWPORTS = {
  desktop1920: { id: "1920x1080", width: 1920, height: 1080, scale: 1, mobile: false },
  desktop1440: { id: "1440x900", width: 1440, height: 900, scale: 1, mobile: false },
  laptop1366: { id: "1366x768", width: 1366, height: 768, scale: 1, mobile: false },
  laptop1280: { id: "1280x800", width: 1280, height: 800, scale: 1, mobile: false },
  phone430: { id: "430x932", width: 430, height: 932, scale: 2, mobile: true },
  phone390: { id: "390x844", width: 390, height: 844, scale: 2, mobile: true },
  phone375: { id: "375x667", width: 375, height: 667, scale: 2, mobile: true },
} satisfies Record<string, VP>;

export type Card = { id: string; kind: string; color: string | null; number: number | null };

export async function startHarness(outName: string, port = 3998, chromePort = 9337) {
  const OUT = path.join(HERE, "out", outName) + "/";
  mkdirSync(OUT, { recursive: true });
  const app = express();
  const dist = `${REPO}/client/dist`;
  app.use(express.static(dist));
  app.get(/.*/, (_req: unknown, res: { sendFile(p: string): void }) => res.sendFile(`${dist}/index.html`));
  const httpServer = createServer(app);
  const io = new Server(httpServer);
  const store = new Store(":memory:");
  const manager = new RoomManager({ store, rng: secureRng });
  attachSockets(io, manager);
  await new Promise<void>((r) => httpServer.listen(port, r));
  const BASE = `http://localhost:${port}`;
  const { cdp, close } = await launch(path.join(HERE, "out", `chrome-profile-${outName}`), chromePort);

  let passed = 0;
  let failed = 0;
  const report = (label: string, ok: boolean, detail = "") => {
    console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  (" + detail + ")" : ""}`);
    ok ? passed++ : failed++;
  };

  type Page = Awaited<ReturnType<typeof newPage>> & { vp: VP; target: string };
  const open: string[] = [];
  async function closeAll() {
    for (const t of open.splice(0)) await cdp.send("Target.closeTarget", { targetId: t }).catch(() => {});
  }
  /** A fresh browser context at `vp`, with `setup` run against localStorage before loading. */
  async function page(vp: VP, name: string, setup: string, ready: string): Promise<Page> {
    const before = new Set(((await cdp.send("Target.getTargets")) as any).targetInfos.map((t: any) => t.targetId));
    const p = (await newPage(cdp, name, vp)) as Page;
    p.vp = vp;
    p.target = ((await cdp.send("Target.getTargets")) as any).targetInfos.find((t: any) => t.type === "page" && !before.has(t.targetId))?.targetId;
    open.push(p.target);
    if (!vp.mobile) {
      await p.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await p.send("Emulation.setUserAgentOverride", {
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36",
      });
    }
    // A fresh tab occasionally stalls on its first load; one retry.
    await p.goto(`${BASE}/`).catch(() => p.goto(`${BASE}/`));
    await p.evaluate(`localStorage.clear(); localStorage.setItem("gc.profile", JSON.stringify({ name: ${JSON.stringify(name.split("-")[0])}, avatar: { hairStyle: "sweep" } })); ${setup}`);
    await p.goto(`${BASE}/`);
    await p.waitFor(`document.querySelector(${JSON.stringify(ready)})`, 10000);
    await delay(400);
    await p.send("Page.bringToFront");
    return p;
  }
  const seat = (s: { code: string; token: string }) =>
    `localStorage.setItem("gc.seat", ${JSON.stringify(JSON.stringify({ code: s.code, token: s.token }))});`;
  const game = (code: string) => (manager.sessionOf(code) as any).game;
  /** Pushes the current (test-modified) state to every client. */
  const broadcast = (code: string, by: string) => manager.updateProfile(code, by, {});

  /** A started room where it's your turn; `opponents` bots; timer off. */
  function room(players: number) {
    const host = manager.createRoom("Alex", { hairStyle: "sweep" });
    for (let i = 1; i < players; i++) manager.addBot(host.code, host.playerId);
    manager.updateSettings(host.code, host.playerId, { turnTimer: 0, botDifficulty: "easy" });
    manager.start(host.code, host.playerId);
    manager.connect(host.code, host.playerId); // hold the seat so the autopilot doesn't play it
    const g = game(host.code);
    g.turn = g.players.findIndex((p: any) => p.id === host.playerId);
    g.forcedCardId = null;
    return host;
  }

  async function finish() {
    await close();
    httpServer.close();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  }

  return { OUT, BASE, manager, cdp, report, page, closeAll, seat, game, broadcast, room, finish, get failed() { return failed; }, fail: () => failed++ };
}
