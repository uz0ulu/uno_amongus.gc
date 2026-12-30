import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RESTORE_AT, RESTORE_WINDOW_MS, type ScrollHost, createKeyboardRestore } from "./keyboard";
import { CARD_COLORS } from "./palette";

/** A page that Safari scrolls around, with a fake clock. */
function fakePage(maxY = 0) {
  let now = 0;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let nextId = 1;
  const page = { x: 0, y: 0, maxY, scrollCalls: 0 };
  const host: ScrollHost = {
    scrollX: () => page.x,
    scrollY: () => page.y,
    scrollTo: (x, y) => {
      page.scrollCalls++;
      page.x = x;
      page.y = Math.min(Math.max(0, y), page.maxY + 400); // Safari may sit past the end
    },
    maxScrollY: () => page.maxY,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.push({ at: now + ms, fn, id });
      return id;
    },
    clearTimeout: (id) => {
      timers = timers.filter((t) => t.id !== id);
    },
  };
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers = timers.filter((t) => t !== due);
      now = due.at;
      due.fn();
    }
    now = end;
  };
  return { page, host, advance };
}

describe("iPhone keyboard displacement (lib/keyboard.ts)", () => {
  it("puts the game screen back after Done, even when Safari left it past the end", () => {
    const { page, host, advance } = fakePage(0); // the table: a screen that never scrolls
    const k = createKeyboardRestore(host);
    k.focusIn(true);
    page.y = 260; // Safari lifts the page to show the chat input above the keyboard
    k.focusOut(false); // Done
    advance(RESTORE_AT.at(-1)! + 1);
    expect(page.y).toBe(0);
  });

  it("keeps re-applying while the keyboard animates away, then stops", () => {
    const { page, host, advance } = fakePage(0);
    const k = createKeyboardRestore(host);
    k.focusIn(true);
    page.y = 200;
    k.focusOut(false);
    advance(130);
    page.y = 90; // Safari moves the page again mid-animation
    k.viewportChanged();
    expect(page.y).toBe(0);
    advance(RESTORE_WINDOW_MS);
    expect(k.saved).toBeNull();
    page.y = 50;
    k.viewportChanged(); // long after: not ours to touch
    expect(page.y).toBe(50);
  });

  it("restores the lobby or results scroll position from before typing, not the top", () => {
    const { page, host, advance } = fakePage(900);
    const k = createKeyboardRestore(host);
    page.y = 420;
    k.focusIn(true);
    page.y = 700;
    k.focusOut(false);
    advance(800);
    expect(page.y).toBe(420);
  });

  it("repeated messages: sending keeps focus, and only the final Done restores", () => {
    const { page, host, advance } = fakePage(0);
    const k = createKeyboardRestore(host);
    k.focusIn(true);
    page.y = 240;
    for (let i = 0; i < 3; i++) advance(500); // three messages sent, field still focused
    expect(page.y).toBe(240);
    expect(page.scrollCalls).toBe(0);
    k.focusOut(false);
    advance(800);
    expect(page.y).toBe(0);
  });

  it("moving straight to another field keeps the original position", () => {
    const { page, host, advance } = fakePage(600);
    const k = createKeyboardRestore(host);
    page.y = 100;
    k.focusIn(true);
    page.y = 300;
    k.focusOut(true); // to the room code field
    k.focusIn(true);
    page.y = 350;
    k.focusOut(false);
    advance(800);
    expect(page.y).toBe(100);
  });

  it("reopening the keyboard mid-close keeps the first position", () => {
    const { page, host, advance } = fakePage(0);
    const k = createKeyboardRestore(host);
    k.focusIn(true);
    page.y = 250;
    k.focusOut(false);
    advance(50);
    k.focusIn(true); // tapped the chat input again at once
    page.y = 260;
    k.focusOut(false);
    advance(800);
    expect(page.y).toBe(0);
  });

  it("intentional scrolling wins: a touch after the keyboard closed stops the restore", () => {
    const { page, host, advance } = fakePage(900);
    const k = createKeyboardRestore(host);
    page.y = 100;
    k.focusIn(true);
    page.y = 400;
    k.focusOut(false);
    advance(130);
    expect(page.y).toBe(100);
    k.userScroll(); // the player starts scrolling the lobby
    page.y = 600;
    advance(800);
    k.viewportChanged();
    expect(page.y).toBe(600);
  });

  it("ignores non-text focus (buttons, cards, sliders) and does nothing without a field", () => {
    const { page, host, advance } = fakePage(500);
    const k = createKeyboardRestore(host);
    page.y = 300;
    k.focusIn(false);
    k.focusOut(false);
    k.viewportChanged();
    advance(2000);
    expect(page.y).toBe(300);
    expect(page.scrollCalls).toBe(0);
  });
});

describe("played wild: selected-color interior (app.css)", () => {
  const css = readFileSync(path.resolve(__dirname, "../app.css"), "utf8");
  const tableTsx = readFileSync(path.resolve(__dirname, "../screens/Table.tsx"), "utf8");

  it("the played wild's interior is --chosen, which is CARD_COLORS[game.currentColor]", () => {
    expect(css).toMatch(/\.pile__top\[data-wild\] \.card__face \{\s*background: var\(--chosen\);/);
    expect(tableTsx).toContain('"--chosen": CARD_COLORS[game.currentColor]');
    expect(tableTsx).toContain("data-chosen={game.currentColor}");
  });

  it("yellow uses the numbered cards' dark ink; hand wilds keep the black interior", () => {
    expect(css).toMatch(/\.pile__top\[data-wild\]\[data-chosen="yellow"\] \.card \{\s*color: #1b1f26;/);
    expect(css).toMatch(/\.card--dark-ink \{\s*color: #1b1f26;/);
    expect(css).toMatch(/\.card--wild \.card__face \{[^}]*background: #16191f;/);
  });

  it("the four-color border still uses exactly the CARD_COLORS values", () => {
    const ring = css.match(/\.card--wild \{[^}]*conic-gradient\(([^)]*)\)/)![1]!;
    for (const hex of Object.values(CARD_COLORS)) expect(ring).toContain(hex);
  });
});
