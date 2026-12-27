/**
 * On laptops the expanded chat history sits in the free space left of a screen's centred
 * column. Returns the width it may use, or null when there isn't room (it then opens as a
 * compact panel above the input instead).
 */
export function sideChatWidth(viewport: number, column: number): number | null {
  const free = (viewport - column) / 2 - 32;
  return free >= 240 ? Math.min(320, free) : null;
}
