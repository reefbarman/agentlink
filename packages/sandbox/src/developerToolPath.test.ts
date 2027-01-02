import { expect, it } from "vitest";
import { developerToolPath } from "./developerToolPath.js";

it("keeps user toolchains ahead of developer tools and system shims", () => {
  expect(developerToolPath("/shims:/local/bin:/usr/bin:/bin", "/Dev")).toBe(
    "/shims:/local/bin:/Dev/usr/bin:/usr/bin:/bin",
  );
});

it("appends developer tools when the system bin directory is absent", () => {
  expect(developerToolPath("/shims:/bin", "/Dev")).toBe(
    "/shims:/bin:/Dev/usr/bin",
  );
});

it("preserves an existing developer tools entry before system shims", () => {
  const hostPath = "/Dev/usr/bin:/shims:/usr/bin";
  expect(developerToolPath(hostPath, "/Dev")).toBe(hostPath);
});
