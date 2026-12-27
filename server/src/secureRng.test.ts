import { describe, expect, it } from "vitest";
import { secureRng } from "./secureRng.js";

describe("secureRng", () => {
  it("returns values in [0, 1)", () => {
    for (let i = 0; i < 10_000; i++) {
      const v = secureRng();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it("is roughly uniform", () => {
    const buckets = new Array<number>(10).fill(0);
    const n = 50_000;
    for (let i = 0; i < n; i++) buckets[Math.floor(secureRng() * 10)]!++;
    for (const count of buckets) {
      expect(count).toBeGreaterThan(n / 10 - 800);
      expect(count).toBeLessThan(n / 10 + 800);
    }
  });
});
