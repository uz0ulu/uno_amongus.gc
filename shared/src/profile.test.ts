import { describe, expect, it } from "vitest";
import {
  AVATAR_OPTIONS,
  CHAT_MAX_LENGTH,
  DEFAULT_AVATAR,
  NAME_MAX_LENGTH,
  randomAvatar,
  sanitizeAvatar,
  sanitizeChat,
  sanitizeName,
} from "./profile.js";
import { createRng } from "./rng.js";

describe("sanitizeAvatar", () => {
  it("keeps a valid avatar", () => {
    const avatar = { ...DEFAULT_AVATAR, hairStyle: "bun", extra: "beanie", shade: 0.8 } as const;
    expect(sanitizeAvatar(avatar)).toEqual(avatar);
  });

  it("replaces unknown values and drops unknown keys", () => {
    const out = sanitizeAvatar({ hairStyle: "mohawk", extra: "cap", evil: "<script>", shade: "dark" });
    expect(out.hairStyle).toBe(DEFAULT_AVATAR.hairStyle);
    expect(out.extra).toBe("cap");
    expect(out.shade).toBe(DEFAULT_AVATAR.shade);
    expect(Object.keys(out).sort()).toEqual(Object.keys(DEFAULT_AVATAR).sort());
  });

  it("clamps the shade slider", () => {
    expect(sanitizeAvatar({ shade: 5 }).shade).toBe(1);
    expect(sanitizeAvatar({ shade: -1 }).shade).toBe(0);
    expect(sanitizeAvatar({ shade: Number.NaN }).shade).toBe(DEFAULT_AVATAR.shade);
  });

  it("handles garbage input", () => {
    for (const input of [null, undefined, 3, "x", []]) expect(sanitizeAvatar(input)).toEqual(DEFAULT_AVATAR);
  });

  it("covers every option the editor offers", () => {
    expect(AVATAR_OPTIONS.background).toHaveLength(12);
    expect(AVATAR_OPTIONS.faceShape).toHaveLength(4);
    expect(AVATAR_OPTIONS.skinTone).toHaveLength(12);
    for (const key of ["hairStyle", "hairColor", "expression", "outfit", "outfitColor", "extra"] as const) {
      expect(AVATAR_OPTIONS[key]).toHaveLength(6);
    }
  });
});

describe("randomAvatar", () => {
  it("always produces a valid avatar", () => {
    const rng = createRng(1);
    for (let i = 0; i < 200; i++) {
      const avatar = randomAvatar(rng);
      expect(sanitizeAvatar(avatar)).toEqual(avatar);
    }
  });
});

describe("names and chat", () => {
  it("trims, collapses whitespace and limits names", () => {
    expect(sanitizeName("  Alex   P  ")).toBe("Alex P");
    expect(sanitizeName("x".repeat(40))).toHaveLength(NAME_MAX_LENGTH);
    expect(sanitizeName("   ")).toBeNull();
    expect(sanitizeName(42)).toBeNull();
  });

  it("strips control and invisible characters", () => {
    expect(sanitizeName("Al\u0000ex​")).toBe("Alex");
    expect(sanitizeChat("hi\nthere")).toBe("hi there");
  });

  it("does not split emoji when truncating", () => {
    const name = sanitizeName("😀".repeat(20))!;
    expect(Array.from(name)).toHaveLength(NAME_MAX_LENGTH);
    expect(name).not.toContain("�");
  });

  it("limits chat messages", () => {
    expect(sanitizeChat("a".repeat(500))).toHaveLength(CHAT_MAX_LENGTH);
    expect(sanitizeChat("")).toBeNull();
  });
});
