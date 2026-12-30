// Raised hand cards must never be clipped, and the hovered card sits above its neighbours.
// Hands of 1–30 cards; first, middle and last card; desktop, laptop and phone (emulated).
// Also: single click / single tap plays exactly one card, and a swipe that scrolls the
// hand never plays one.
//
//   npm run build
//   node_modules/.bin/tsx tests/browser/hand.mts [label]     (label names the screenshot set)
import { type Card, VIEWPORTS, delay, startHarness } from "./harness.mts";

const runLabel = process.argv[2] ?? "run";
const h = await startHarness("hand", 3996, 9338);
const { report, page, closeAll, seat, game, broadcast, room, OUT } = h;

let synth = 0;
const card = (kind: string, color: string | null, number: number | null = null): Card => ({ id: `c${800000 + ++synth}`, kind, color, number });
/** `n` cards. "playable": every card can be played on the red top card; "mixed": about half can. */
function makeHand(n: number, mix: "playable" | "mixed"): Card[] {
  const out: Card[] = [];
  for (let i = 0; i < n; i++) {
    if (mix === "mixed" && i % 2 === 1) out.push(card("number", "blue", (i % 4) + 1)); // never matches red 5... unless 5
    else if (i % 9 === 8) out.push(card("wild", null));
    else if (i % 9 === 7) out.push(card("skip", "red"));
    else out.push(card("number", "red", i % 10));
  }
  return out;
}
function setUp(n: number, mix: "playable" | "mixed") {
  const host = room(4);
  const g = game(host.code);
  const me = g.players.find((p: any) => p.id === host.playerId);
  g.drawPile.push(...me.hand.splice(0));
  me.hand.push(...makeHand(n, mix));
  g.discardPile.push(card("number", "red", 5));
  g.currentColor = "red";
  g.stack = 0;
  g.stackMin = 0;
  broadcast(host.code, host.playerId);
  return host;
}

type Box = { l: number; t: number; r: number; b: number; w: number; h: number };
const PROBE = (i: number) => `JSON.stringify((() => {
  const cards = [...document.querySelectorAll(".hand__card")];
  const c = cards[${i}], sc = document.querySelector(".hand__scroll");
  const box = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height }; };
  const cr = box(c), s = box(sc), corner = c.querySelector(".card__corner--tl");
  const owner = (x, y) => { const e = document.elementFromPoint(x, y); return e ? cards.indexOf(e.closest(".hand__card")) : -2; };
  const m = new DOMMatrix(getComputedStyle(c).transform);
  return { card: cr, scroll: s, corner: corner ? box(corner) : null, lift: Math.round(m.m42), count: cards.length,
    topLeft: owner(cr.l + cr.w * 0.3, cr.t + 2), topRight: owner(cr.r - cr.w * 0.12, cr.t + 2), rightMid: owner(cr.r - cr.w * 0.12, cr.t + cr.h * 0.5),
    cornerOwner: corner ? owner(box(corner).l + box(corner).w / 2, box(corner).t + 1) : -3, playable: c.classList.contains("card--playable"),
    label: c.getAttribute("aria-label"), z: getComputedStyle(c).zIndex };
})())`;

const SIZES = [1, 7, 10, 15, 20, 25, 30];
const desktops = [VIEWPORTS.desktop1920, VIEWPORTS.desktop1440, VIEWPORTS.laptop1366, VIEWPORTS.laptop1280];
const phones = [VIEWPORTS.phone430, VIEWPORTS.phone390, VIEWPORTS.phone375];
const SHOTS = new Set(["7-1280x800-middle", "30-1280x800-last", "30-1280x800-first", "10-390x844-middle", "25-390x844-last"]);

try {
  const cases: [number, "playable" | "mixed"][] = [...SIZES.map((n) => [n, "playable"] as [number, "playable"]), [15, "mixed"]];
  for (const [n, mix] of cases) {
    for (const vp of [...desktops, ...phones]) {
      const host = setUp(n, mix);
      const p = await page(vp, `Alex-hand-${n}-${vp.id}`, seat(host), ".hand__card");
      await delay(500); // deal animation
      const tag = `[hand ${n}${mix === "mixed" ? " mixed" : ""} ${vp.id}]`;
      const positions = n === 1 ? [["only", 0]] : [["first", 0], ["middle", Math.floor((n - 1) / 2)], ["last", n - 1]];
      for (const [where, idx0] of positions as [string, number][]) {
        // In a mixed hand test the nearest playable card.
        const idx = mix === "mixed" ? ((await p.evaluate(`(() => { const cs = [...document.querySelectorAll(".hand__card")]; let best = -1; cs.forEach((c, i) => { if (c.classList.contains("card--playable") && (best < 0 || Math.abs(i - ${idx0}) < Math.abs(best - ${idx0}))) best = i; }); return best; })()`)) as number) : idx0;
        await p.evaluate(`(() => { const sc = document.querySelector(".hand__scroll"), c = document.querySelectorAll(".hand__card")[${idx}]; sc.scrollLeft = c.offsetLeft - (sc.clientWidth - c.offsetWidth) / 2; })()`);
        await delay(350);
        const pre = JSON.parse((await p.evaluate(PROBE(idx))) as string);
        // Point inside this card's own visible strip (the next card overlaps its right side).
        const next = idx + 1 < pre.count ? JSON.parse((await p.evaluate(PROBE(idx + 1))) as string).card as Box : null;
        const stripR = next ? Math.min(pre.card.r, next.l) : pre.card.r;
        const x = (pre.card.l + stripR) / 2;
        const y = pre.card.t + pre.card.h * 0.45;
        if (!vp.mobile) {
          await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
          await delay(350);
        }
        const s = JSON.parse((await p.evaluate(PROBE(idx))) as string);
        const wantLift = vp.mobile ? -14 : -22;
        const label = `${tag} ${where} card ${vp.mobile ? "raised" : "hovered"}`;
        report(`${label}: lifted ${-wantLift}px as before`, s.playable && s.lift === wantLift, `lift=${s.lift}`);
        report(`${label}: whole card inside the hand area (top border not cut)`, s.card.t >= s.scroll.t - 0.5 && s.card.b <= s.scroll.b + 0.5, `card ${s.card.t.toFixed(1)}..${s.card.b.toFixed(1)} area ${s.scroll.t.toFixed(1)}..${s.scroll.b.toFixed(1)}`);
        report(`${label}: top border and corner number are visible (hit test)`, s.topLeft === idx && s.cornerOwner === idx, `topLeft=${s.topLeft} corner=${s.cornerOwner}`);
        if (!vp.mobile && idx < n - 1) {
          report(`${label}: drawn above its right-hand neighbour`, s.topRight === idx && s.rightMid === idx, `topRight=${s.topRight} rightMid=${s.rightMid} z=${s.z}`);
        }
        const key = `${n}-${vp.id}-${where}`;
        if (SHOTS.has(key) && mix === "playable") {
          const clip = { x: 0, y: Math.max(0, s.scroll.t - 60), width: vp.width, height: Math.min(vp.height - Math.max(0, s.scroll.t - 60), s.scroll.h + 90), scale: 1 };
          const { data } = await p.send("Page.captureScreenshot", { format: "png", clip });
          (await import("node:fs")).writeFileSync(`${OUT}${runLabel}-${key}.png`, Buffer.from(data, "base64"));
        }
        if (!vp.mobile) {
          await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });
          await delay(250);
        }
      }

      // A swipe that scrolls the hand (starting on a card) never plays a card.
      const scrollable = (await p.evaluate(`(() => { const sc = document.querySelector(".hand__scroll"); return sc.scrollWidth > sc.clientWidth + 2; })()`)) as boolean;
      if (vp.mobile && scrollable) {
        await p.evaluate(`document.querySelector(".hand__scroll").scrollLeft = 0`);
        await delay(400);
        const before = game(host.code).players.find((q: any) => q.id === host.playerId).hand.length;
        const r = JSON.parse((await p.evaluate(PROBE(1))) as string).card as Box;
        const sx = r.l + 8, sy = r.t + r.h / 2;
        await p.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: sx + 200, y: sy }] });
        for (let i = 1; i <= 12; i++) {
          await p.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: sx + 200 - i * 15, y: sy }] });
          await delay(16);
        }
        await p.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await delay(600);
        const scrolled = (await p.evaluate(`document.querySelector(".hand__scroll").scrollLeft`)) as number;
        const after = game(host.code).players.find((q: any) => q.id === host.playerId).hand.length;
        report(`${tag} swiping the hand scrolls it and plays nothing`, scrolled > 0 && after === before, `scrollLeft=${scrolled} hand ${before}->${after}`);
      }

      if (!vp.mobile) {
        // The enlarged hand area must not swallow clicks on your own avatar (and its pencil).
        const own = (await p.evaluate(`(() => { const a = document.querySelector(".seat--you .avatar-edit"), pen = a.querySelector(".avatar-edit__pencil"); const pts = [a, pen].map((e) => { const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.bottom - 3]; }); return pts.every(([x, y]) => document.elementFromPoint(x, y)?.closest(".avatar-edit") === a); })()`)) as boolean;
        report(`${tag} your avatar and its pencil stay clickable above the hand`, own);
      }
      if (!vp.mobile && scrollable) {
        // A mouse wheel over the cards still scrolls the hand sideways.
        await p.evaluate(`document.querySelector(".hand__scroll").scrollLeft = 0`);
        await delay(300);
        const r = JSON.parse((await p.evaluate(PROBE(2))) as string).card as Box;
        await p.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: r.l + 10, y: r.t + r.h / 2, deltaX: 0, deltaY: 300 });
        await delay(500);
        const sl = (await p.evaluate(`document.querySelector(".hand__scroll").scrollLeft`)) as number;
        report(`${tag} the mouse wheel over the cards scrolls the hand`, sl > 0, `scrollLeft=${sl}`);
      }

      // One click / one tap on a number card plays exactly that card, once.
      const idx = (await p.evaluate(`(() => { const cs = [...document.querySelectorAll(".hand__card")]; const mid = Math.floor((cs.length - 1) / 2); let best = -1; cs.forEach((c, i) => { if (c.classList.contains("card--playable") && /^(Red|red)/.test(c.getAttribute("aria-label") || "") && !/skip/i.test(c.getAttribute("aria-label") || "") && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i; }); return best; })()`)) as number;
      if (idx >= 0) {
        await p.evaluate(`(() => { const sc = document.querySelector(".hand__scroll"), c = document.querySelectorAll(".hand__card")[${idx}]; sc.scrollLeft = c.offsetLeft - (sc.clientWidth - c.offsetWidth) / 2; })()`);
        await delay(450);
        const pre = JSON.parse((await p.evaluate(PROBE(idx))) as string);
        const next = idx + 1 < pre.count ? JSON.parse((await p.evaluate(PROBE(idx + 1))) as string).card as Box : null;
        const x = (pre.card.l + (next ? Math.min(pre.card.r, next.l) : pre.card.r)) / 2, y = pre.card.t + pre.card.h * 0.45;
        const g = game(host.code);
        const before = g.players.find((q: any) => q.id === host.playerId).hand.length;
        const seq = g.turnSeq;
        const discards = g.discardPile.length;
        if (vp.mobile) {
          await p.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
          await p.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        } else {
          await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
          await delay(250);
          await p.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
          await p.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
        }
        await delay(700);
        const g2 = game(host.code);
        const after = g2.players.find((q: any) => q.id === host.playerId).hand.length;
        const top = g2.discardPile.at(-1);
        const me = g2.players.find((q: any) => q.id === host.playerId);
        const exactlyOne = g2.discardPile.length === discards + 1 && `${top.color} ${top.number}` === pre.label && (n === 1 || g2.turnSeq > seq);
        // Overload rule (rules.ts, OVERLOAD_THRESHOLD = 20): still holding 20+ after the play eliminates you.
        const handOk = before - 1 >= 20 ? me.eliminated && after === 0 : after === before - 1;
        report(`${tag} a single ${vp.mobile ? "tap" : "click"} plays exactly that card, once (${pre.label})${before - 1 >= 20 ? "; 20+ left, so Overload eliminates as the rules say" : ""}`, exactlyOne && handOk, `hand ${before}->${after} discard +${g2.discardPile.length - discards}`);
      }
      await closeAll();
    }
  }
} catch (err) {
  console.error(err);
  h.fail();
} finally {
  await h.finish();
}
