/**
 * iPhone Safari keyboard displacement.
 *
 * When a text field gains focus, iOS Safari scrolls the page (the layout viewport) so the
 * field sits above the keyboard, and pans the visual viewport on top of that. When the
 * keyboard closes (Done, or tapping away after sending a chat message) Safari often leaves
 * the page scrolled: the header is pushed off the top and an empty band shows below the chat
 * input. Our screens are laid out for the full viewport (the table is exactly 100dvh), so the
 * right state after the keyboard closes is the scroll position from before it opened.
 *
 * The controller remembers that position when a text field gains focus and puts it back once
 * focus leaves text fields, a few times over while Safari animates the keyboard away (its
 * viewport resize events keep arriving for a few hundred ms). Moving between fields keeps the
 * first position. Any touch or wheel scroll by the player after the keyboard closes ends the
 * restore at once, so intentional scrolling, the hand's sideways scroll and the chat history's
 * own scroll are never fought. Nothing here runs while a field is focused.
 */

export interface ScrollHost {
  scrollX(): number;
  scrollY(): number;
  scrollTo(x: number, y: number): void;
  /** Largest valid page scrollTop. */
  maxScrollY(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** Restore attempts after focus leaves the last field, while the keyboard animates away (ms). */
export const RESTORE_AT = [0, 120, 350, 700] as const;
/** After this, viewport resizes are no longer treated as the keyboard closing (ms). */
export const RESTORE_WINDOW_MS = 1000;

export interface KeyboardRestore {
  focusIn(isField: boolean): void;
  /** `nextIsField`: focus is moving straight to another text field. */
  focusOut(nextIsField: boolean): void;
  /** visualViewport resize or scroll. */
  viewportChanged(): void;
  /** The player touched or wheeled: whatever they do with the page now is intentional. */
  userScroll(): void;
  /** Saved position, for tests. */
  readonly saved: { x: number; y: number } | null;
}

export function createKeyboardRestore(host: ScrollHost): KeyboardRestore {
  let saved: { x: number; y: number } | null = null;
  let focused = false;
  let restoring = false;
  let timers: unknown[] = [];
  let windowEnd: unknown = null;

  const stop = () => {
    for (const t of timers) host.clearTimeout(t);
    timers = [];
    if (windowEnd !== null) host.clearTimeout(windowEnd);
    windowEnd = null;
    restoring = false;
    saved = null;
  };

  const restore = () => {
    if (!saved || focused) return;
    const y = Math.max(0, Math.min(saved.y, host.maxScrollY()));
    // Always call scrollTo: Safari can report the old offset while the visual viewport is
    // still panned, and a scrollTo to the same position resets that pan.
    host.scrollTo(saved.x, y);
  };

  return {
    get saved() {
      return saved;
    },
    focusIn(isField) {
      if (!isField) return;
      if (restoring) {
        // Back into a field before the old keyboard finished closing: keep the original spot.
        for (const t of timers) host.clearTimeout(t);
        timers = [];
        if (windowEnd !== null) host.clearTimeout(windowEnd);
        windowEnd = null;
        restoring = false;
      }
      if (!focused && !saved) saved = { x: host.scrollX(), y: host.scrollY() };
      focused = true;
    },
    focusOut(nextIsField) {
      if (!focused || nextIsField) return;
      focused = false;
      if (!saved) return;
      restoring = true;
      timers = RESTORE_AT.map((ms) => host.setTimeout(restore, ms));
      windowEnd = host.setTimeout(stop, RESTORE_WINDOW_MS);
    },
    viewportChanged() {
      if (restoring) restore();
    },
    userScroll() {
      if (restoring) stop();
    },
  };
}

const NON_TEXT_INPUTS = new Set(["range", "checkbox", "radio", "button", "submit", "reset", "color", "file", "image"]);

export function isTextField(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLTextAreaElement) return true;
  return el instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(el.type);
}

/** Wires the controller to the page. Safe to call once at startup on every browser. */
export function installKeyboardRestore(): KeyboardRestore {
  const root = document.scrollingElement ?? document.documentElement;
  const controller = createKeyboardRestore({
    scrollX: () => window.scrollX,
    scrollY: () => window.scrollY,
    scrollTo: (x, y) => window.scrollTo(x, y),
    maxScrollY: () => Math.max(0, root.scrollHeight - window.innerHeight),
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (h) => window.clearTimeout(h as number),
  });
  document.addEventListener("focusin", (e) => controller.focusIn(isTextField(e.target)), true);
  document.addEventListener("focusout", (e) => controller.focusOut(isTextField((e as FocusEvent).relatedTarget)), true);
  window.visualViewport?.addEventListener("resize", () => controller.viewportChanged());
  window.visualViewport?.addEventListener("scroll", () => controller.viewportChanged());
  // Touches that begin after the keyboard closed are the player's own scrolling.
  window.addEventListener("touchstart", () => controller.userScroll(), { passive: true, capture: true });
  window.addEventListener("wheel", () => controller.userScroll(), { passive: true, capture: true });
  return controller;
}
