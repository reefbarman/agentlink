import type { TerminalCommandResult } from "../core/capabilities/terminal.js";

// Observation only: even a binding-only command can report these failures without
// suggesting native execution, which would lose the network restriction.
export function macSandboxDiagnostics(
  security: TerminalCommandResult["security"],
  output: string,
  exitCode: number | null,
) {
  if (
    security?.route !== "sandbox" ||
    security.confinement !== "verified-baseline" ||
    security.routeReason !== "verified-local-macos" ||
    !exitCode
  )
    return undefined;

  if (/\buv_uptime returned EPERM\b/.test(output)) {
    return {
      code: "sandbox_host_integration",
      message:
        "Node's os.uptime() failed with uv_uptime EPERM. The macOS sandbox can block this system query. Inspect the failing call before treating this as a test regression. Network grants do not fix it.",
      automatic_retry: false,
      options: [{ action: "inspect_uptime_dependency", same_command: false }],
    };
  }
  if (
    /java\.io\.FileNotFoundException: \/Users\/[^/\r\n]+\/\.gradle\/native\/[\w.-]+\/osx-[\w-]+\/libnative-platform\.dylib\.lock \(Operation not permitted\)/.test(
      output,
    )
  ) {
    return {
      code: "sandbox_host_integration",
      message:
        "Gradle could not lock its native library in the host cache. Check for a writable sandbox-local GRADLE_USER_HOME with the required dependencies already cached. Keep --offline for offline builds and do not delete the host lock.",
      automatic_retry: false,
      options: [
        { action: "inspect_writable_gradle_cache", same_command: false },
      ],
    };
  }
  return undefined;
}
