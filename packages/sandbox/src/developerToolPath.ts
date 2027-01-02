import path from "node:path";

export function developerToolPath(
  hostPath: string,
  developerDirectory: string,
): string {
  // Prefer user toolchains, but reach the selected tools before Apple's shims.
  const bin = path.posix.join(developerDirectory, "usr", "bin");
  const entries = hostPath.split(":");
  const system = entries.findIndex((entry) => /^\/usr\/bin\/*$/.test(entry));
  const position = system === -1 ? entries.length : system;
  if (entries.slice(0, position).includes(bin)) return hostPath;
  entries.splice(position, 0, bin);
  return entries.join(":");
}
