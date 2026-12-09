/**
 * End index for `text.slice(start, end)` holding at most `maxLength` UTF-16
 * code units without cutting a surrogate pair in half.
 *
 * A lone surrogate cannot be encoded as UTF-8, so storage layers such as
 * Arrow replace it with U+FFFD. Text that was cut mid-pair therefore reads
 * back different from what was written, which fails any later verification
 * that compares the two. Steps back one unit when the cut would separate a
 * high surrogate from its low surrogate, unless that would make no progress.
 */
export function surrogateSafeEnd(
  text: string,
  start: number,
  maxLength: number,
): number {
  const end = Math.min(text.length, start + maxLength);
  return end - 1 > start && splitsPair(text, end) ? end - 1 : end;
}

/** `text.slice(0, maxLength)` that never ends between a surrogate pair's halves. */
export function surrogateSafeTruncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const end = Math.max(0, maxLength);
  return text.slice(0, splitsPair(text, end) ? end - 1 : end);
}

function splitsPair(text: string, index: number): boolean {
  return (
    index > 0 &&
    index < text.length &&
    isHighSurrogate(text.charCodeAt(index - 1)) &&
    isLowSurrogate(text.charCodeAt(index))
  );
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
