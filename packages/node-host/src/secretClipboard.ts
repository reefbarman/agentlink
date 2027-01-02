import { randomBytes, randomInt, randomUUID } from "node:crypto";

import {
  createSecretMasker,
  maskSecretsDeep,
  MIN_MASKABLE_SECRET_LENGTH,
  type MaskableSecret,
  type SecretMasker,
} from "./secretMasking.js";

export const DEFAULT_SECRET_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_SECRET_LENGTH = 64 * 1024;
export const MAX_HELD_SECRETS = 50;
const SECRET_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9._/-]{0,63}$/;

/** One encrypted slot owned by the host, such as VS Code SecretStorage. */
export interface SecretClipboardStorage {
  get(): Promise<string | undefined>;
  set(value: string): Promise<void>;
  delete(): Promise<void>;
}

/** Everything a model may know about a held secret. Never its value. */
export interface HeldSecretSummary {
  /** Identifies this exact value, so a later replacement is not mistaken for it. */
  readonly id: string;
  readonly name: string;
  /** Where the value came from, in words. */
  readonly source: string;
  readonly capturedAt: number;
  readonly expiresAt: number;
  /** When a command that received the value last succeeded. */
  readonly deliveredAt?: number;
  readonly checks: SecretChecks;
}

/** Simple problems that usually mean the wrong thing was captured. */
export interface SecretChecks {
  readonly looksMasked: boolean;
  readonly surroundingWhitespace: boolean;
  readonly multiline: boolean;
  /** Other held secrets with the same value. */
  readonly sameAs: readonly string[];
}

interface HeldSecret extends MaskableSecret {
  /** New for every capture, so an approval never covers a later value. */
  readonly id: string;
  readonly source: string;
  readonly capturedAt: number;
  readonly expiresAt: number;
  deliveredAt?: number;
}

/** Safe to show: the message never contains a value. */
export class SecretClipboardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretClipboardError";
  }
}

export type GeneratedSecretFormat =
  | "hex"
  | "base64"
  | "base64url"
  | "alphanumeric";

const ALPHANUMERIC =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** `length` is random bytes, or characters for `alphanumeric`. */
export function generateSecretValue(
  format: GeneratedSecretFormat,
  length: number,
): string {
  if (!Number.isSafeInteger(length) || length < 16 || length > 512) {
    throw new SecretClipboardError("length must be from 16 to 512");
  }
  return format === "alphanumeric"
    ? Array.from(
        { length },
        () => ALPHANUMERIC[randomInt(ALPHANUMERIC.length)],
      ).join("")
    : randomBytes(length).toString(format);
}

/**
 * Holds secrets so an agent can move them by name. Only the host code that
 * delivers a value should call `read`; everything else returns metadata.
 */
export class SecretClipboard {
  private readonly held = new Map<string, HeldSecret>();
  private readonly reserved = new Set<string>();
  /** Discarded and expired values stay masked while this process lives. */
  private readonly retired: MaskableSecret[] = [];
  private masker: SecretMasker | undefined;
  private loading: Promise<void> | undefined;
  private writes: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;
  private readonly ttlMs: number;

  constructor(
    /** Undefined holds secrets in memory only. */
    private readonly storage: SecretClipboardStorage | undefined,
    options: { now?: () => number; ttlMs?: number } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? DEFAULT_SECRET_TTL_MS;
  }

  /** Loads held secrets. A failed load is retried on the next call. */
  ready(): Promise<void> {
    this.loading ??= this.load().catch((error: unknown) => {
      this.loading = undefined;
      throw error;
    });
    return this.loading;
  }

  async list(): Promise<HeldSecretSummary[]> {
    await this.prepare();
    return [...this.held.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((secret) => this.summarize(secret));
  }

  async get(name: string): Promise<HeldSecretSummary | undefined> {
    await this.prepare();
    const secret = this.held.get(name);
    return secret && this.summarize(secret);
  }

  /**
   * Returns the value for delivery. The result must never reach a model,
   * transcript or log.
   */
  async read(name: string): Promise<{ id: string; value: string } | undefined> {
    await this.prepare();
    const secret = this.held.get(name);
    return secret && { id: secret.id, value: secret.value };
  }

  /**
   * Claims a name and a free slot before something creates a show-once value,
   * so there is always room to hold the result. Returns the release function.
   */
  async reserve(name: string): Promise<() => void> {
    assertSecretName(name);
    await this.prepare();
    if (this.reserved.has(name)) {
      throw new SecretClipboardError(
        `Another capture of ${name} is still in progress.`,
      );
    }
    const names = new Set([...this.held.keys(), ...this.reserved, name]);
    if (names.size > MAX_HELD_SECRETS) throw clipboardFull();
    this.reserved.add(name);
    return () => this.reserved.delete(name);
  }

  /**
   * Holds a value. When it cannot be saved it is still kept in memory, because
   * the source may have shown it only once; `persisted` is then false.
   */
  async put(input: {
    name: string;
    value: string;
    source: string;
    replace?: boolean;
  }): Promise<{ summary: HeldSecretSummary; persisted: boolean }> {
    const { name, value, source } = input;
    assertSecretName(name);
    assertSecretValue(value);
    await this.prepare();
    const previous = this.held.get(name);
    if (previous && !input.replace) {
      throw new SecretClipboardError(
        `A secret named ${name} is already held. Use another name, or set replace to true.`,
      );
    }
    if (!previous && this.held.size >= MAX_HELD_SECRETS) {
      throw clipboardFull();
    }
    if (previous) this.retire(previous);
    const capturedAt = this.now();
    const secret: HeldSecret = {
      id: randomUUID(),
      name,
      value,
      source,
      capturedAt,
      expiresAt: capturedAt + this.ttlMs,
    };
    this.held.set(name, secret);
    this.masker = undefined;
    const persisted = await this.save().then(
      () => this.storage !== undefined,
      () => false,
    );
    return { summary: this.summarize(secret), persisted };
  }

  async markDelivered(name: string, id: string): Promise<void> {
    await this.prepare();
    const secret = this.held.get(name);
    if (!secret || secret.id !== id) return;
    secret.deliveredAt = this.now();
    // The delivery itself succeeded, so a failed note about it is harmless.
    await this.save().catch(() => undefined);
  }

  /** With `id`, leaves a value alone if it replaced the one that was meant. */
  async discard(name: string, id?: string): Promise<boolean> {
    await this.prepare();
    const secret = this.held.get(name);
    if (!secret || (id !== undefined && secret.id !== id)) return false;
    this.held.delete(name);
    this.retire(secret);
    await this.save();
    return true;
  }

  /** Whether `mask` has anything to look for. Call `ready` first. */
  hasMaskedValues(): boolean {
    return this.held.size > 0 || this.retired.length > 0;
  }

  /** Masks every held value. Call `ready` first. */
  mask(text: string): string {
    return this.getMasker()(text);
  }

  maskDeep<T>(value: T): T {
    return maskSecretsDeep(value, this.getMasker());
  }

  private getMasker(): SecretMasker {
    this.masker ??= createSecretMasker([
      ...this.held.values(),
      ...this.retired,
    ]);
    return this.masker;
  }

  private summarize(secret: HeldSecret): HeldSecretSummary {
    const { id, name, source, capturedAt, expiresAt, deliveredAt, value } =
      secret;
    return {
      id,
      name,
      source,
      capturedAt,
      expiresAt,
      ...(deliveredAt === undefined ? {} : { deliveredAt }),
      checks: {
        looksMasked: /^[*•●.xX\s-]+$/u.test(value) || /[*•●]{4,}/u.test(value),
        surroundingWhitespace: value !== value.trim(),
        multiline: /[\r\n]/.test(value.trim()),
        sameAs: [...this.held.values()]
          .filter((other) => other !== secret && other.value === value)
          .map((other) => other.name),
      },
    };
  }

  private retire(secret: HeldSecret): void {
    this.retired.push({ name: secret.name, value: secret.value });
    this.masker = undefined;
  }

  private async prepare(): Promise<void> {
    await this.ready();
    const expired = [...this.held.values()].filter(
      (secret) => secret.expiresAt <= this.now(),
    );
    if (expired.length === 0) return;
    for (const secret of expired) {
      this.held.delete(secret.name);
      this.retire(secret);
    }
    // Expired values are already unusable; the next save removes them.
    await this.save().catch(() => undefined);
  }

  private async load(): Promise<void> {
    const raw = await this.storage?.get();
    if (!raw) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // JSON.parse errors quote their input, so do not pass the cause on.
      throw new SecretClipboardError("The held secrets could not be read.");
    }
    for (const item of Array.isArray(parsed) ? parsed : []) {
      if (isHeldSecret(item)) this.held.set(item.name, item);
    }
    this.masker = undefined;
  }

  private save(): Promise<void> {
    const { storage } = this;
    if (!storage) return Promise.resolve();
    const write = this.writes.then(() =>
      this.held.size === 0
        ? storage.delete()
        : storage.set(JSON.stringify([...this.held.values()])),
    );
    this.writes = write.catch(() => undefined);
    return write;
  }
}

function clipboardFull(): SecretClipboardError {
  return new SecretClipboardError(
    `${MAX_HELD_SECRETS} secrets are already held. Discard some first.`,
  );
}

export function assertSecretName(name: string): void {
  if (!SECRET_NAME_PATTERN.test(name)) {
    throw new SecretClipboardError(
      "A secret name must start with a letter and use only letters, numbers, '.', '_', '/' and '-', up to 64 characters.",
    );
  }
}

export function assertSecretValue(value: string): void {
  if (value.length < MIN_MASKABLE_SECRET_LENGTH) {
    throw new SecretClipboardError(
      `The value is empty or shorter than ${MIN_MASKABLE_SECRET_LENGTH} characters, which is too short to mask reliably. Nothing was stored.`,
    );
  }
  if (value.length > MAX_SECRET_LENGTH) {
    throw new SecretClipboardError(
      `The value is longer than ${MAX_SECRET_LENGTH} characters. Nothing was stored.`,
    );
  }
  // U+FFFD marks bytes that were not text, so the value is already damaged.
  if (/[\0\uFFFD\p{Surrogate}]/u.test(value)) {
    throw new SecretClipboardError(
      "The value contains binary data, which is not supported. Nothing was stored.",
    );
  }
}

function isHeldSecret(value: unknown): value is HeldSecret {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.id === "string" &&
    typeof item.name === "string" &&
    typeof item.value === "string" &&
    typeof item.source === "string" &&
    typeof item.capturedAt === "number" &&
    typeof item.expiresAt === "number" &&
    (item.deliveredAt === undefined || typeof item.deliveredAt === "number")
  );
}
