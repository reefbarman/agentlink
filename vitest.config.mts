import { TestPartsSequencer } from "./vitest.testPartsSequencer.mts";
import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  define: {
    __DEV_BUILD__: "true",
  },
  resolve: {
    alias: {
      vscode: path.resolve(import.meta.dirname, "src/__mocks__/vscode.ts"),
    },
  },
  test: {
    // Let jsdom provide browser storage instead of Node's file-backed Web Storage.
    execArgv: ["--no-experimental-webstorage"],
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    // Each test file runs in its own process so isolatedHome.ts can redirect
    // os.homedir(). Worker threads cannot, and isolatedHome.ts rejects them.
    pool: "forks",
    sequence: { sequencer: TestPartsSequencer },
    // Absolute so workspaces that inherit this config (apps/desktop) resolve it.
    setupFiles: [
      path.resolve(import.meta.dirname, "src/testing/isolatedHome.ts"),
      path.resolve(import.meta.dirname, "src/testing/skipFsync.ts"),
      path.resolve(import.meta.dirname, "src/testing/patientWaits.ts"),
      path.resolve(import.meta.dirname, "src/testing/vitestSetup.ts"),
    ],
    // Vitest's 5s default is too short for a loaded CI runner.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
