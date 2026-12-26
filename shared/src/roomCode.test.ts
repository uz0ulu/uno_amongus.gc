import { describe, expect, it } from "vitest";
import { createRng } from "./rng.js";
import { ROOM_CODE_ALPHABET, generateRoomCode, normalizeRoomCode } from "./roomCode.js";

describe("room codes", () => {
  it("generates 6 unambiguous characters", () => {
    const rng = createRng(3);
    for (let i = 0; i < 1000; i++) {
      const code = generateRoomCode(rng);
      expect(code).toHaveLength(6);
      for (const ch of code) expect(ROOM_CODE_ALPHABET).toContain(ch);
      expect(code).not.toMatch(/[01OIL]/);
    }
  });

  it("normalizes user input", () => {
    expect(normalizeRoomCode("k4p 9xq")).toBe("K4P9XQ");
    expect(normalizeRoomCode("K4P-9XQ")).toBe("K4P9XQ");
  });

  it("rejects characters outside the alphabet", () => {
    expect(normalizeRoomCode("K4P9X0")).toBeNull();
    expect(normalizeRoomCode("K4P9XO")).toBeNull();
  });

  it("rejects wrong lengths", () => {
    expect(normalizeRoomCode("K4P9X")).toBeNull();
    expect(normalizeRoomCode("K4P9XQZ")).toBeNull();
  });
});
