import { describe, expect, it } from "vitest";
import { createRng, shuffle } from "./rng.js";

describe("rng", () => {
  it("is deterministic for a seed", () => {
    const a = createRng(42);
    const b = createRng(42);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });

  it("stays in [0, 1)", () => {
    const r = createRng(7);
    for (let i = 0; i < 10_000; i++) {
      const v = r();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe("shuffle", () => {
  it("keeps every item and does not mutate the input", () => {
    const input = Array.from({ length: 100 }, (_, i) => i);
    const out = shuffle(input, createRng(1));
    expect(input).toEqual(Array.from({ length: 100 }, (_, i) => i));
    expect([...out].sort((x, y) => x - y)).toEqual(input);
    expect(out).not.toEqual(input);
  });

  it("is reproducible from the seed", () => {
    const input = Array.from({ length: 50 }, (_, i) => i);
    expect(shuffle(input, createRng(9))).toEqual(shuffle(input, createRng(9)));
  });
});
