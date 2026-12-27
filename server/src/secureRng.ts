import { randomInt } from "node:crypto";
import type { Rng } from "@gc/shared";

const RANGE = 2 ** 48 - 1; // randomInt's maximum span

/**
 * Cryptographically secure random source for shuffles, deals and Relay swaps.
 * There is no seed to store or leak; persisted rounds keep the card order itself.
 */
export const secureRng: Rng = () => randomInt(0, RANGE) / RANGE;
