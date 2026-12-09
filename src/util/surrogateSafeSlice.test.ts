import { describe, expect, it } from "vitest";

import {
  surrogateSafeEnd,
  surrogateSafeTruncate,
} from "./surrogateSafeSlice.js";

describe("surrogateSafeEnd", () => {
  it("returns the plain end when no pair is cut", () => {
    expect(surrogateSafeEnd("abcdef", 0, 3)).toBe(3);
    expect(surrogateSafeEnd("abc", 1, 10)).toBe(3);
    expect(surrogateSafeEnd("😀😀", 0, 2)).toBe(2);
  });

  it("steps back before a low surrogate", () => {
    expect(surrogateSafeEnd("a😀b", 0, 2)).toBe(1);
    expect(surrogateSafeEnd("xa😀b", 1, 2)).toBe(2);
  });

  it("still makes progress when the window holds only a high surrogate", () => {
    expect(surrogateSafeEnd("😀", 0, 1)).toBe(1);
  });
});

describe("surrogateSafeTruncate", () => {
  it("keeps short text and truncates long text", () => {
    expect(surrogateSafeTruncate("abc", 5)).toBe("abc");
    expect(surrogateSafeTruncate("abcdef", 3)).toBe("abc");
  });

  it("drops a pair rather than leaving half of it", () => {
    expect(surrogateSafeTruncate("a😀b", 2)).toBe("a");
    expect(surrogateSafeTruncate("😀", 1)).toBe("");
  });
});
