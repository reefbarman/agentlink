import { createHash } from "node:crypto";
import { parseFrontmatter } from "./skillDiscovery.js";

export const MCP_SKILLS_EXTENSION = "io.modelcontextprotocol/skills";
const SKILL_FILE = "SKILL.md";
const MAX_SKILL_FILES = 512;
const MAX_SKILL_BYTES = 16 * 1024 * 1024;
const MAX_SKILLS = 256;
const MAX_PAGES = 16;
const MAX_URI_LENGTH = 4096;
const MAX_FRONTMATTER_DEPTH = 32;
const MAX_FRONTMATTER_BYTES = 128 * 1024;
const DIGEST = /^sha256:[a-f0-9]{64}(?![\s\S])/u;
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
// Check the raw URI before URL parsing (which can normalize traversal away).
const RESOURCE_URI = /^[a-z][a-z\d+.-]*:[a-z\d._~!$&'()*+,;=:@%/[\]-]+$/iu;

export interface McpSkill {
  uri: string;
  name: string;
  description: string;
  /** Digest of the complete normalized manifest, not just SKILL.md. */
  revision: string;
  /** Manifest paths, including SKILL.md. Text availability is verified on read. */
  paths: string[];
}

type SkillRequest = (
  method: "skills/list" | "skills/get" | "resources/read",
  params: Record<string, string>,
) => Promise<unknown>;

type SkillResource = { uri: string; digest: string; size: number };

interface SkillManifest {
  skill: McpSkill;
  frontmatter: string;
  resources: ReadonlyMap<string, SkillResource>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function supportsMcpSkills(capabilities: unknown): boolean {
  const cap = asRecord(capabilities);
  return Boolean(
    asRecord(cap?.resources) &&
    asRecord(asRecord(cap?.extensions)?.[MCP_SKILLS_EXTENSION]),
  );
}

function isResourceUri(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_URI_LENGTH &&
    RESOURCE_URI.test(value) &&
    !/\s|%(?![a-f\d]{2})/iu.test(value)
  );
}

function isSafeSegment(segment: string): boolean {
  return (
    segment !== "" &&
    segment !== "." &&
    segment !== ".." &&
    !/[\\/:\p{Cc}]/u.test(segment) &&
    !/%[a-f\d]{2}/iu.test(segment)
  );
}

function decodePath(path: string): string[] | undefined {
  try {
    const segments = path
      .split("/")
      .map((segment) => decodeURIComponent(segment));
    return segments.every(isSafeSegment) ? segments : undefined;
  } catch {
    return undefined;
  }
}

function skillUriRoot(uri: string, name: string): string | undefined {
  if (!uri.endsWith(`/${SKILL_FILE}`)) return undefined;
  const root = uri.slice(0, -SKILL_FILE.length);
  // The authority is the first namespace segment in skill://. Other URI
  // schemes may instead have an ordinary authority (including a port).
  const namespace = /^([a-z][a-z\d+.-]*:)(?:\/\/([^/]*))?(.*)\/$/iu.exec(root);
  if (!namespace) return undefined;
  const [, , authority, rawPath] = namespace;
  const path = rawPath?.replace(/^\//u, "");
  const segments = decodePath(path || authority || "");
  return segments?.at(-1) === name ? root : undefined;
}

function sha256(content: string | Buffer): string {
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

/** Canonical JSON for comparison and hashing; no silent coercion of YAML values. */
function canonicalFrontmatter(input: unknown): string {
  let budget = MAX_FRONTMATTER_BYTES;
  function charge(part: string): string {
    budget -= part.length;
    if (budget < 0)
      throw new Error("MCP skill frontmatter exceeds its size limit.");
    return part;
  }
  function visit(value: unknown, depth: number): string {
    if (depth > MAX_FRONTMATTER_DEPTH) {
      throw new Error("MCP skill frontmatter exceeds its nesting limit.");
    }
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))
    ) {
      return charge(JSON.stringify(value));
    }
    if (Array.isArray(value)) {
      budget -= value.length;
      return `${charge("[")}${value.map((item) => visit(item, depth + 1)).join(",")}${charge("]")}`;
    }
    const record = asRecord(value);
    if (!record || Object.getPrototypeOf(record) !== Object.prototype) {
      throw new Error("MCP skill frontmatter is not JSON-compatible.");
    }
    const keys = Object.keys(record);
    budget -= keys.length * 2;
    const opening = charge("{");
    const fields = keys
      .sort()
      .map(
        (key) =>
          `${charge(JSON.stringify(key))}:${visit(record[key], depth + 1)}`,
      );
    return `${opening}${fields.join(",")}${charge("}")}`;
  }
  return visit(input, 0);
}

function parseSkillManifest(input: unknown): SkillManifest | undefined {
  const entry = asRecord(input);
  const frontmatter = asRecord(entry?.frontmatter);
  const { name, description } = frontmatter ?? {};
  const uri = entry?.uri;
  const files = entry?.resources;
  if (
    !isResourceUri(uri) ||
    typeof name !== "string" ||
    name.length > 64 ||
    !SKILL_NAME.test(name) ||
    typeof description !== "string" ||
    description.length > 2048 ||
    !description.trim() ||
    [...description].length > 1024 ||
    !Array.isArray(files) ||
    files.length === 0 ||
    files.length > MAX_SKILL_FILES
  )
    return undefined;

  const root = skillUriRoot(uri, name);
  if (!root) return undefined;
  const resources = new Map<string, SkillResource>();
  let totalSize = 0;
  for (const file of files) {
    const { uri: fileUri, digest, size } = asRecord(file) ?? {};
    if (
      !isResourceUri(fileUri) ||
      !fileUri.startsWith(root) ||
      typeof digest !== "string" ||
      !DIGEST.test(digest) ||
      typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size < 0
    )
      return undefined;
    const path = decodePath(fileUri.slice(root.length))?.join("/");
    if (!path || resources.has(path)) return undefined;
    totalSize += size;
    if (totalSize > MAX_SKILL_BYTES) return undefined;
    resources.set(path, { uri: fileUri, digest, size });
  }
  if (resources.get(SKILL_FILE)?.uri !== uri) return undefined;

  let yaml: string;
  try {
    yaml = canonicalFrontmatter(frontmatter);
  } catch {
    return undefined;
  }
  const paths = [...resources.keys()].sort();
  const revision = sha256(
    JSON.stringify([uri, yaml, paths.map((path) => resources.get(path))]),
  );
  return {
    skill: { uri, name, description, revision, paths },
    frontmatter: yaml,
    resources,
  };
}

export async function listMcpSkills(
  request: SkillRequest,
): Promise<McpSkill[]> {
  const skills: McpSkill[] = [];
  const seenCursors = new Set<string>();
  const seenUris = new Set<string>();
  let cursor: string | undefined;
  let count = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = asRecord(
      await request("skills/list", cursor === undefined ? {} : { cursor }),
    );
    if (!Array.isArray(result?.skills))
      throw new Error("Invalid MCP skills list.");
    count += result.skills.length;
    if (count > MAX_SKILLS)
      throw new Error("MCP skills list exceeds its item limit.");
    for (const entry of result.skills) {
      const uri = asRecord(entry)?.uri;
      if (isResourceUri(uri)) {
        if (seenUris.has(uri))
          throw new Error("MCP skills list repeats a skill URI.");
        seenUris.add(uri);
      }
      // A server may publish dynamic skills alongside verifiable ones. Only
      // expose skills whose complete resource manifests this host can verify.
      const manifest = parseSkillManifest(entry);
      if (manifest) skills.push(manifest.skill);
    }
    const next = result.nextCursor;
    if (next === undefined) return skills;
    if (
      typeof next !== "string" ||
      !next.length ||
      next.length > 4096 ||
      seenCursors.has(next)
    ) {
      throw new Error("Invalid or repeated MCP skills cursor.");
    }
    seenCursors.add(next);
    cursor = next;
  }
  throw new Error("MCP skills list exceeds its page limit.");
}

export async function readMcpSkillFile(
  request: SkillRequest,
  skill: McpSkill,
  relativePath: string,
): Promise<string> {
  if (
    relativePath.length > MAX_URI_LENGTH ||
    !relativePath.split("/").every(isSafeSegment)
  ) {
    throw new Error("Invalid MCP skill path.");
  }
  const { uri, name, description, revision } = skill;
  if (!isResourceUri(uri) || !DIGEST.test(revision))
    throw new Error("Invalid MCP skill manifest.");
  const result = asRecord(await request("skills/get", { uri }));
  const manifest = parseSkillManifest(result?.skill);
  if (
    !manifest ||
    manifest.skill.uri !== uri ||
    manifest.skill.name !== name ||
    manifest.skill.description !== description ||
    manifest.skill.revision !== revision
  ) {
    throw new Error(
      "MCP skill manifest changed or is unverifiable. Refresh the skill listing.",
    );
  }
  const resource = manifest.resources.get(relativePath);
  if (!resource)
    throw new Error("Path is not listed in the MCP skill manifest.");
  const read = asRecord(await request("resources/read", { uri: resource.uri }));
  const contents = read?.contents;
  if (!Array.isArray(contents) || contents.length !== 1) {
    throw new Error("MCP skill read did not return exactly one resource.");
  }
  const content = asRecord(contents[0]);
  if (!content || content.uri !== resource.uri) {
    throw new Error("MCP skill read returned a different resource URI.");
  }
  const { text } = content;
  if (typeof text !== "string" || "blob" in content || text.includes("\0")) {
    throw new Error("MCP skill read did not return a text resource.");
  }
  if (Buffer.byteLength(text, "utf8") !== resource.size) {
    throw new Error("MCP skill file size does not match the manifest.");
  }
  const bytes = Buffer.from(text, "utf8");
  if (bytes.toString("utf8") !== text || sha256(bytes) !== resource.digest) {
    throw new Error("MCP skill file digest does not match the manifest.");
  }
  if (relativePath === SKILL_FILE) {
    let yaml: string | undefined;
    try {
      yaml = canonicalFrontmatter(parseFrontmatter(text));
    } catch {
      // Parser diagnostics can contain untrusted content; report only the failure.
    }
    if (yaml !== manifest.frontmatter) {
      throw new Error(
        "MCP skill YAML frontmatter does not match the manifest.",
      );
    }
  }
  return text;
}
