/** Text written by others, quoted in a task's or job's prompt. */

/** Items quoted in one list. */
const MAX_ITEMS = 20;

/** One line of JSON whose text cannot close a fenced block. */
export function quoted(value: unknown): string {
  return JSON.stringify(value).replace(/`/gu, "\\u0060");
}

export interface QuotedItem {
  readonly short: object;
  /** Left out when there is no room for it. */
  readonly full: object;
}

/**
 * The last items that fit in `left` characters, in order, each in full or
 * else without what only `full` adds.
 */
export function quotedItems(
  items: readonly QuotedItem[],
  left: number,
): string[] {
  const lines: string[] = [];
  for (const item of items.slice(-MAX_ITEMS).reverse()) {
    const full = quoted({ ...item.short, ...item.full });
    const line = full.length <= left ? full : quoted(item.short);
    if (line.length > left) break;
    left -= line.length + 1;
    lines.unshift(line);
  }
  return lines;
}
