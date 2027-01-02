import { describe, expect, it, vi } from "vitest";

import {
  generateSecretValue,
  MAX_HELD_SECRETS,
  SecretClipboard,
  type SecretClipboardStorage,
} from "./secretClipboard.js";
import { createSecretMasker, maskSecretsDeep } from "./secretMasking.js";

// Synthetic values only. The punctuation makes each encoding differ.
const VALUE = 'synthetic/"key"+with & odd=chars?~é';

function memoryStorage(initial?: string) {
  let stored = initial;
  const storage: SecretClipboardStorage = {
    get: async () => stored,
    set: async (value) => {
      stored = value;
    },
    delete: async () => {
      stored = undefined;
    },
  };
  return { storage, stored: () => stored };
}

describe("secret masking", () => {
  const mask = createSecretMasker([{ name: "k", value: VALUE }]);

  it.each([
    ["exact", VALUE],
    ["URL", encodeURIComponent(VALUE)],
    ["form", encodeURIComponent(VALUE).replaceAll("%20", "+")],
    ["JSON", JSON.stringify(VALUE).slice(1, -1)],
    [
      "nested JSON",
      JSON.stringify(JSON.stringify({ token: VALUE })).slice(14, -4),
    ],
    ["base64", Buffer.from(VALUE).toString("base64")],
    ["base64url", Buffer.from(VALUE).toString("base64url")],
    ["hex", Buffer.from(VALUE).toString("hex")],
  ])("masks the %s form", (_form, text) => {
    expect(mask(`before ${text} after`)).toBe("before [secret:k] after");
  });

  it.each(["", "u", "us", "usr:"])(
    "masks base64 when %j comes before the value",
    (prefix) => {
      const masked = mask(
        Buffer.from(`${prefix}${VALUE}:tail`).toString("base64"),
      );
      expect(masked).toContain("[secret:k]");
      const leftover = masked.replace("[secret:k]", "");
      expect(leftover.length).toBeLessThan(prefix.length * 2 + 14);
    },
  );

  it("masks each long line of a multi-line key but not its PEM header", () => {
    const line = "SyntheticKeyMaterialLine0123456789abcdef";
    const multiline = createSecretMasker([
      {
        name: "pem",
        value: `-----BEGIN PRIVATE KEY-----\n${line}\n-----END PRIVATE KEY-----`,
      },
    ]);
    expect(multiline(`line 2: ${line}`)).toBe("line 2: [secret:pem]");
    expect(multiline("-----BEGIN PRIVATE KEY-----")).toBe(
      "-----BEGIN PRIVATE KEY-----",
    );
  });

  it("prefers the longer secret when one contains another", () => {
    const both = createSecretMasker([
      { name: "short", value: "synthetic-password" },
      { name: "url", value: "postgres://user:synthetic-password@host/db" },
    ]);
    expect(both("postgres://user:synthetic-password@host/db")).toBe(
      "[secret:url]",
    );
  });

  it("masks nested strings and keys, and keeps unchanged values as they are", () => {
    const clean = { a: ["fine"] };
    expect(maskSecretsDeep(clean, mask)).toBe(clean);
    expect(maskSecretsDeep({ [VALUE]: [{ text: VALUE }], n: 1 }, mask)).toEqual(
      { "[secret:k]": [{ text: "[secret:k]" }], n: 1 },
    );
  });
});

describe("SecretClipboard", () => {
  it("never includes a value in its summaries and survives a reload", async () => {
    const { storage } = memoryStorage();
    const { summary, persisted } = await new SecretClipboard(storage).put({
      name: "api/key",
      value: VALUE,
      source: "entered by the user",
    });
    expect(persisted).toBe(true);
    expect(JSON.stringify(summary)).not.toContain("synthetic");

    const reloaded = new SecretClipboard(storage);
    expect(await reloaded.list()).toEqual([summary]);
    expect((await reloaded.read("api/key"))?.value).toBe(VALUE);
    expect(reloaded.mask(VALUE)).toBe("[secret:api/key]");
  });

  it("refuses to overwrite without replace, and gives a replacement a new id", async () => {
    const clipboard = new SecretClipboard(memoryStorage().storage);
    await clipboard.put({ name: "k", value: "synthetic-one", source: "s" });
    const first = await clipboard.read("k");
    await expect(
      clipboard.put({ name: "k", value: "synthetic-two", source: "s" }),
    ).rejects.toThrow("already held");
    await clipboard.put({
      name: "k",
      value: "synthetic-two",
      source: "s",
      replace: true,
    });
    expect((await clipboard.read("k"))?.id).not.toBe(first?.id);
    // The old value may still be visible somewhere, so it stays masked.
    expect(clipboard.mask("synthetic-one")).toBe("[secret:k]");
  });

  it("removes expired and discarded values from storage but keeps masking them", async () => {
    let now = 0;
    const { storage, stored } = memoryStorage();
    const clipboard = new SecretClipboard(storage, {
      now: () => now,
      ttlMs: 100,
    });
    await clipboard.put({ name: "old", value: "synthetic-old", source: "s" });
    now = 100;
    expect(await clipboard.read("old")).toBeUndefined();
    expect(stored()).toBeUndefined();
    await clipboard.put({ name: "new", value: "synthetic-new", source: "s" });
    expect(await clipboard.discard("new")).toBe(true);
    expect(stored()).toBeUndefined();
    expect(clipboard.mask("synthetic-old synthetic-new")).toBe(
      "[secret:old] [secret:new]",
    );
  });

  it("keeps a show-once value in memory when saving fails", async () => {
    const clipboard = new SecretClipboard({
      ...memoryStorage().storage,
      set: vi.fn().mockRejectedValue(new Error("locked")),
    });
    const { persisted } = await clipboard.put({
      name: "k",
      value: VALUE,
      source: "s",
    });
    expect(persisted).toBe(false);
    expect((await clipboard.read("k"))?.value).toBe(VALUE);
  });

  it("refuses to start a capture when there is no room for the result", async () => {
    const clipboard = new SecretClipboard(memoryStorage().storage);
    for (let index = 0; index < MAX_HELD_SECRETS - 1; index++) {
      await clipboard.put({
        name: `k${index}`,
        value: `synthetic-value-${index}`,
        source: "s",
      });
    }
    const release = await clipboard.reserve("last");
    await expect(clipboard.reserve("extra")).rejects.toThrow("already held");
    await expect(clipboard.reserve("last")).rejects.toThrow("in progress");
    release();
    await clipboard.reserve("extra");
  });

  it("does not discard a value that replaced the intended one", async () => {
    const clipboard = new SecretClipboard(memoryStorage().storage);
    await clipboard.put({ name: "k", value: "synthetic-one", source: "s" });
    const id = (await clipboard.read("k"))!.id;
    await clipboard.put({
      name: "k",
      value: "synthetic-two",
      source: "s",
      replace: true,
    });
    expect(await clipboard.discard("k", id)).toBe(false);
    expect((await clipboard.read("k"))?.value).toBe("synthetic-two");
  });

  it("rejects damaged text, and still masks if some was stored earlier", async () => {
    const value = "synthetic\uD800damaged";
    const clipboard = new SecretClipboard(memoryStorage().storage);
    await expect(
      clipboard.put({ name: "k", value, source: "s" }),
    ).rejects.toThrow("binary data");
    expect(createSecretMasker([{ name: "k", value }])(`x ${value}`)).toBe(
      "x [secret:k]",
    );
  });

  it("works without storage, and says the value was not saved", async () => {
    const clipboard = new SecretClipboard(undefined);
    for (const name of ["a", "b"]) {
      const { persisted } = await clipboard.put({
        name,
        value: `synthetic-value-${name}`,
        source: "s",
      });
      expect(persisted).toBe(false);
    }
    expect(await clipboard.discard("a")).toBe(true);
    expect((await clipboard.list()).map(({ name }) => name)).toEqual(["b"]);
  });

  it("does not quote damaged storage in its error", async () => {
    const clipboard = new SecretClipboard(
      memoryStorage("synthetic-damaged").storage,
    );
    const error = await clipboard.list().catch((caught: unknown) => caught);
    expect(String(error)).toContain("could not be read");
    expect(String(error)).not.toContain("synthetic-damaged");
  });

  it("reports placeholders, whitespace and duplicates", async () => {
    const clipboard = new SecretClipboard(memoryStorage().storage);
    await clipboard.put({
      name: "a",
      value: "postgres://user:********@host/db",
      source: "s",
    });
    const { summary } = await clipboard.put({
      name: "b",
      value: "postgres://user:********@host/db",
      source: "s",
    });
    expect(summary.checks).toMatchObject({ looksMasked: true, sameAs: ["a"] });
    const padded = await clipboard.put({
      name: "c",
      value: " synthetic-padded",
      source: "s",
    });
    expect(padded.summary.checks.surroundingWhitespace).toBe(true);
  });

  it("generates distinct values in each format", () => {
    expect(generateSecretValue("hex", 32)).toMatch(/^[0-9a-f]{64}$/);
    expect(generateSecretValue("alphanumeric", 40)).toMatch(
      /^[A-Za-z0-9]{40}$/,
    );
    expect(
      Buffer.from(generateSecretValue("base64", 32), "base64"),
    ).toHaveLength(32);
    expect(generateSecretValue("base64url", 32)).not.toBe(
      generateSecretValue("base64url", 32),
    );
    expect(() => generateSecretValue("hex", 4)).toThrow("length");
  });
});
