import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { sideChatWidth } from "./chatLayout";
import { DEFAULT_PRACTICE, loadPractice } from "./storage";

const clientDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function withStorage(values: Record<string, string>) {
  const store = new Map(Object.entries(values));
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  };
}

afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("Play with Bots preferences", () => {
  it("default to the 10-second timer", () => {
    withStorage({});
    expect(DEFAULT_PRACTICE.turnTimer).toBe(10);
    expect(loadPractice()).toEqual({ bots: 3, botDifficulty: "easy", turnTimer: 10 });
  });

  it("load a preference saved before 1.1 without errors", () => {
    for (const [old, now] of [
      [30, 15],
      [60, 15],
      [15, 15],
      [0, 0],
      [7, 7],
    ] as const) {
      withStorage({ "gc.practice": JSON.stringify({ bots: 4, botDifficulty: "hard", turnTimer: old }) });
      expect(loadPractice()).toEqual({ bots: 4, botDifficulty: "hard", turnTimer: now });
    }
    withStorage({ "gc.practice": "{not json" });
    expect(loadPractice()).toEqual(DEFAULT_PRACTICE);
  });
});

describe("expanded chat on laptops", () => {
  it("uses the space left of the column when it fits, else the compact panel", () => {
    expect(sideChatWidth(1440, 480)).toBe(320);
    expect(sideChatWidth(1024, 480)).toBe(240);
    expect(sideChatWidth(900, 480)).toBeNull();
    expect(sideChatWidth(390, 480)).toBeNull();
  });
});

describe("SpiteDeck branding", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = path.join(dir, f);
      return statSync(p).isDirectory() ? files(p) : [p];
    });

  it("names the game SpiteDeck in the tab title, metadata and favicon", () => {
    const html = readFileSync(path.join(clientDir, "index.html"), "utf8");
    expect(html).toContain("<title>SpiteDeck</title>");
    expect(html).toContain('property="og:title" content="SpiteDeck"');
    expect(html).toContain('rel="icon" type="image/svg+xml" href="/favicon.svg"');
    expect(readFileSync(path.join(clientDir, "public/favicon.svg"), "utf8")).toContain("<svg");
  });

  it("leaves no Among Us GC branding in what players see", () => {
    const sources = files(path.join(clientDir, "src")).filter((f) => !f.endsWith(".test.ts"));
    for (const file of [...sources, path.join(clientDir, "index.html")]) {
      const text = readFileSync(file, "utf8").replace(/@gc\/(shared|client|server)/g, "").replace(/"gc\.\w+"/g, "");
      expect(text, file).not.toMatch(/among\s*us/i);
      expect(text, file).not.toMatch(/>\s*GC\s*</);
    }
  });

  it("puts SD on card backs", () => {
    const card = readFileSync(path.join(clientDir, "src/components/Card.tsx"), "utf8");
    expect(card).toContain('<span className="card__back-label">SD</span>');
  });
});
