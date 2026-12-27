import {
  COLORS,
  type Card,
  type CardKind,
  LAST_CARD_PENALTY,
  OVERLOAD_THRESHOLD,
  canPlayCard,
  drawValue,
} from "@gc/shared";
import { describe, expect, it } from "vitest";
import { DRAW_CARDS, LAST_CARD_RULES, OUT_RULES, WILD_KINDS, cardHelp, followedBy, stacksOn } from "./cardHelp";

const card = (kind: CardKind, color: Card["color"] = null): Card => ({ id: `t-${kind}`, kind, color, number: kind === "number" ? 5 : null });
const isWildKind = (kind: CardKind) => (WILD_KINDS as readonly string[]).includes(kind);
const any = (kind: CardKind) => card(kind, isWildKind(kind) ? null : "red");
/** A table whose stack was last raised by `last` (stack total deliberately larger than any card). */
const stackAfter = (last: CardKind) => ({
  stack: 40,
  stackMin: drawValue({ kind: last }),
  currentColor: "blue" as const,
  topCard: any(last),
});

const ALL: CardKind[] = ["number", "skip", "reverse", "draw2", "draw4", "shield", "sweep", ...WILD_KINDS];

describe("card instructions match the engine", () => {
  it("stacking: each draw card lists exactly the stacks the engine accepts, in any color, whatever the total", () => {
    for (const { kind } of DRAW_CARDS) {
      const accepted = DRAW_CARDS.filter((last) =>
        COLORS.every((color) => canPlayCard(stackAfter(last.kind), card(kind, isWildKind(kind) ? null : color))),
      ).map((d) => d.kind);
      expect(stacksOn(kind), kind).toEqual(accepted);
      const followers = DRAW_CARDS.filter((next) => canPlayCard(stackAfter(kind), any(next.kind))).map((d) => d.kind);
      expect(followedBy(kind), kind).toEqual(followers);
    }
  });

  it("only draw cards, Shield and Wild Relay can answer a stack, as each card's text says", () => {
    for (const kind of ALL) {
      const playable = canPlayCard(stackAfter("draw2"), any(kind));
      const says = cardHelp(any(kind)).stack;
      expect(says.startsWith("Yes"), `${kind}: ${says}`).toBe(playable);
    }
  });

  it("every wild explains color choice, stacks, the next player and two players", () => {
    for (const kind of WILD_KINDS) {
      const help = cardHelp(card(kind));
      expect(help.name.length).toBeGreaterThan(0);
      for (const field of [help.does, help.when, help.color, help.stack, help.next, help.twoPlayer]) {
        expect(field && field.length > 10, `${kind}`).toBe(true);
      }
    }
    expect(cardHelp(card("relay")).name).toBe("Wild Relay");
    expect(cardHelp(card("recoil4")).twoPlayer).toContain("you do not play again");
  });

  it("standard Wild goes on any card without a stack, never on a stack", () => {
    for (const top of ALL) {
      expect(canPlayCard({ stack: 0, stackMin: 0, currentColor: "green", topCard: any(top) }, card("wild"))).toBe(true);
    }
    expect(canPlayCard(stackAfter("draw2"), card("wild"))).toBe(false);
  });

  it("FAQ numbers come from the rule constants", () => {
    expect(LAST_CARD_RULES.catch).toContain(`draw ${LAST_CARD_PENALTY} cards`);
    expect(LAST_CARD_RULES.window).toContain("no time limit");
    expect(JSON.stringify(LAST_CARD_RULES)).not.toMatch(/1\.5|protected|seconds/);
    expect(OUT_RULES.overload).toContain(`${OVERLOAD_THRESHOLD} cards`);
  });
});
