/**
 * Replaces held secret values in text before a model, transcript or log sees
 * it. This is a safety net for accidents: a program that deliberately encodes
 * a value some other way can still get it past exact matching.
 */

/** Shorter values would match ordinary text, so they cannot be masked. */
export const MIN_MASKABLE_SECRET_LENGTH = 8;

/** A line of a multi-line secret must be this long to be masked by itself. */
const MIN_MASKABLE_LINE_LENGTH = 20;
/** Shorter base64 fragments would match ordinary text. */
const MIN_BASE64_FRAGMENT_LENGTH = 10;

export interface MaskableSecret {
  readonly name: string;
  readonly value: string;
}

export function secretMaskLabel(name: string): string {
  return `[secret:${name}]`;
}

/**
 * Base64 encodes three bytes at a time, so a value inside a longer string
 * (such as `user:token`) encodes differently at each of three alignments.
 * Returns the characters that depend only on the value at each alignment.
 */
function base64Fragments(bytes: Buffer): string[] {
  const fragments = [bytes.toString("base64"), bytes.toString("base64url")];
  for (let offset = 0; offset < 3; offset++) {
    const encoded = Buffer.concat([
      Buffer.alloc(offset),
      bytes,
      Buffer.alloc(3),
    ]).toString("base64");
    const fragment = encoded.slice(
      Math.ceil((offset * 8) / 6),
      Math.floor(((offset + bytes.length) * 8) / 6),
    );
    fragments.push(
      fragment,
      fragment.replaceAll("+", "-").replaceAll("/", "_"),
    );
  }
  return fragments.filter(
    (fragment) => fragment.length >= MIN_BASE64_FRAGMENT_LENGTH,
  );
}

function jsonEscaped(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

function textForms(value: string): string[] {
  // encodeURIComponent throws on half of a surrogate pair.
  const url = encodeURIComponent(value.replace(/\p{Surrogate}/gu, "\uFFFD"));
  const json = jsonEscaped(value);
  return [
    value,
    url,
    url.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()),
    url.replaceAll("%20", "+"),
    json,
    // JSON inside a JSON string, such as an API response in a tool result.
    jsonEscaped(json),
    json.replaceAll("/", "\\/"),
  ];
}

function secretForms(value: string): string[] {
  const bytes = Buffer.from(value, "utf8");
  const hex = bytes.toString("hex");
  const forms = [
    ...textForms(value),
    ...base64Fragments(bytes),
    hex,
    hex.toUpperCase(),
  ];
  if (/[\r\n]/.test(value)) {
    forms.push(...textForms(value.replace(/\r?\n/g, "\r\n")));
    for (const line of value.split(/\r?\n/)) {
      const text = line.trim();
      // PEM header lines are not secret and appear in ordinary text.
      if (text.length < MIN_MASKABLE_LINE_LENGTH || text.startsWith("-----")) {
        continue;
      }
      forms.push(...textForms(text));
    }
  }
  return forms;
}

export type SecretMasker = (text: string) => string;

/** Longest forms are replaced first, so one secret can contain another. */
export function createSecretMasker(
  secrets: Iterable<MaskableSecret>,
): SecretMasker {
  const labels = new Map<string, string>();
  for (const { name, value } of secrets) {
    if (value.length < MIN_MASKABLE_SECRET_LENGTH) continue;
    for (const form of secretForms(value)) {
      if (!labels.has(form)) labels.set(form, secretMaskLabel(name));
    }
  }
  const forms = [...labels].sort(([a], [b]) => b.length - a.length);
  if (forms.length === 0) return (text) => text;
  return (text) => {
    let masked = text;
    for (const [form, label] of forms) {
      if (masked.includes(form)) masked = masked.replaceAll(form, () => label);
    }
    return masked;
  };
}

/**
 * Masks every string, including object keys, in plain objects and arrays.
 * Returns the same reference when nothing changed.
 */
export function maskSecretsDeep<T>(value: T, mask: SecretMasker): T {
  const seen = new Map<object, unknown>();
  const visit = (item: unknown): unknown => {
    if (typeof item === "string") return mask(item);
    if (typeof item !== "object" || item === null) return item;
    if (seen.has(item)) return seen.get(item);
    seen.set(item, item);
    if (Array.isArray(item)) {
      const next = item.map(visit);
      const result = next.some((entry, index) => entry !== item[index])
        ? next
        : item;
      seen.set(item, result);
      return result;
    }
    const prototype: unknown = Object.getPrototypeOf(item);
    if (prototype !== Object.prototype && prototype !== null) return item;
    let changed = false;
    const entries = Object.entries(item).map(([key, entry]) => {
      const nextKey = mask(key);
      const nextEntry = visit(entry);
      changed ||= nextKey !== key || nextEntry !== entry;
      return [nextKey, nextEntry] as const;
    });
    const result = changed ? Object.fromEntries(entries) : item;
    seen.set(item, result);
    return result;
  };
  return visit(value) as T;
}
