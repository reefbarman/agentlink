#!/usr/bin/env node
// Generates the website's documentation content from the repository's single
// source of truth. Never edit the generated output by hand: it is git-ignored
// and rebuilt before every `astro dev` and `astro build`.
//
// Sources                                         Generated output (site/)
// resources/builtin-skills/documentation/*.md  -> src/content/docs/docs/*.md
// why-agentlink.md                             -> src/content/docs/why-agentlink.md
// documentation README.md (index order)        -> src/generated/sidebar.json
// docs/assets/screenshots/*.png (optimized)    -> src/assets/generated/screenshots/
// media/agentlink.svg                          -> src/assets/generated/, public/favicon.svg
// github-pages/oauth-client.json (byte copy)   -> public/oauth-client.json

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SITE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_DIR = path.resolve(SITE_DIR, "..");
const DOCS_SRC = path.join(REPO_DIR, "resources/builtin-skills/documentation");
const REFS_SRC = path.join(DOCS_SRC, "references");
const WHY_SRC = path.join(REPO_DIR, "why-agentlink.md");

const CONTENT_DIR = path.join(SITE_DIR, "src/content/docs");
const DOCS_OUT = path.join(CONTENT_DIR, "docs");
const WHY_OUT = path.join(CONTENT_DIR, "why-agentlink.md");
const GENERATED_DIR = path.join(SITE_DIR, "src/generated");
const ASSETS_OUT = path.join(SITE_DIR, "src/assets/generated");
const PUBLIC_DIR = path.join(SITE_DIR, "public");

const BASE = "/agentlink";
const REPO_URL = "https://github.com/reefbarman/agentlink";
const BRAND = "#4EC9B0";

/** Pages generated from other sources; editing the Markdown copy is wrong. */
const GENERATED_SOURCES = new Set(["package-contract", "release-notes"]);
/** Exhaustive or generated references, grouped apart from task guides. */
const REFERENCE_SLUGS = new Set(["complete-reference", "package-contract", "release-notes"]);
/** Titles whose H1 does not work as a standalone page title. */
const TITLE_OVERRIDES = {
  "complete-reference": "Complete product reference",
  "release-notes": "Release notes",
};

const toPosix = (p) => p.split(path.sep).join("/");
const repoRel = (abs) => toPosix(path.relative(REPO_DIR, abs));

function resetDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

/** Splits optional leading YAML frontmatter from Markdown. */
function splitFrontmatter(source) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source);
  if (!match) return { data: {}, body: source };
  const data = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv) data[kv[1]] = kv[2].trim();
  }
  return { data, body: source.slice(match[0].length) };
}

/** Calls `fn(line, index)` for each line outside fenced code blocks. */
function mapProseLines(lines, fn) {
  let fence = null;
  return lines.map((line, index) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (
        marker &&
        marker[1][0] === fence[0] &&
        marker[1].length >= fence.length &&
        line.trim() === marker[1]
      ) {
        fence = null;
      }
      return line;
    }
    if (marker) {
      fence = marker[1];
      return line;
    }
    return fn(line, index);
  });
}

/** Removes the first H1 (outside code) and returns it as the page title. */
function extractTitle(body) {
  const lines = body.split("\n");
  let title = null;
  let titleIndex = -1;
  mapProseLines(lines, (line, index) => {
    if (title === null) {
      const h1 = /^#\s+(.+?)\s*#*\s*$/.exec(line);
      if (h1) {
        title = h1[1];
        titleIndex = index;
      }
    }
    return line;
  });
  if (titleIndex >= 0) {
    lines.splice(titleIndex, 1);
    while (lines[titleIndex] !== undefined && lines[titleIndex].trim() === "") {
      lines.splice(titleIndex, 1);
    }
  }
  return { title, body: lines.join("\n") };
}

/** Plain-text summary of the first prose paragraph, for meta descriptions. */
function describe(body, fallback) {
  const paragraphs = body
    .replace(/<!--[\s\S]*?-->/g, "")
    .split(/\n\s*\n/)
    .map((p) => p.trim());
  const first = paragraphs.find((p) => p && !/^(#|```|~~~|[-*+]\s|\d+\.\s|\||>|:::|<)/.test(p));
  const text = (first ?? fallback ?? "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= 200) return text;
  const cut = text.slice(0, 200);
  const sentence = cut.lastIndexOf(". ");
  return sentence > 80 ? cut.slice(0, sentence + 1) : `${cut.replace(/\s+\S*$/, "")}…`;
}

/** Absolute source path -> site route (without base). */
const routes = new Map();

function mapLinkTarget(target, sourceFile) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#")) {
    return target;
  }
  const hashAt = target.indexOf("#");
  const filePart = hashAt >= 0 ? target.slice(0, hashAt) : target;
  const hash = hashAt >= 0 ? target.slice(hashAt) : "";
  if (!filePart) return target;
  const resolved = path.resolve(path.dirname(sourceFile), decodeURI(filePart));
  const route = routes.get(resolved);
  if (route) return `${BASE}${route}${hash}`;
  // Other repository files: link to GitHub rather than leaving a dead link.
  if (resolved.startsWith(REPO_DIR + path.sep) && fs.existsSync(resolved)) {
    const kind = fs.statSync(resolved).isDirectory() ? "tree" : "blob";
    return `${REPO_URL}/${kind}/main/${repoRel(resolved)}${hash}`;
  }
  return target;
}

/** Rewrites inline Markdown link targets outside code spans and fences. */
function rewriteLinks(body, sourceFile) {
  return mapProseLines(body.split("\n"), (line) =>
    line
      .split(/(`+[^`]*`+)/)
      .map((segment, i) =>
        i % 2 === 1
          ? segment
          : segment.replace(
              /\]\(([^)\s]+)((?:\s+"[^"]*")?)\)/g,
              (_all, target, title) => `](${mapLinkTarget(target, sourceFile)}${title})`,
            ),
      )
      .join(""),
  ).join("\n");
}

function yamlString(value) {
  return JSON.stringify(value);
}

function writePage({ sourceFile, outFile, slug, titleOverride, editable }) {
  const raw = fs.readFileSync(sourceFile, "utf8");
  const { data, body: withoutFrontmatter } = splitFrontmatter(raw);
  const { title: h1, body: withoutTitle } = extractTitle(withoutFrontmatter);
  const title = titleOverride ?? h1 ?? slug;
  const description = describe(withoutTitle, data.description);
  const body = rewriteLinks(withoutTitle, sourceFile);

  const frontmatter = [
    "---",
    `title: ${yamlString(title)}`,
    `description: ${yamlString(description)}`,
    editable
      ? `editUrl: ${yamlString(`${REPO_URL}/edit/main/${repoRel(sourceFile)}`)}`
      : "editUrl: false",
    "---",
    "",
    `<!-- Generated by site/scripts/sync-docs.mjs from ${repoRel(sourceFile)}. Do not edit. -->`,
    "",
  ].join("\n");

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${frontmatter}\n${body.trimEnd()}\n`);
  return title;
}

/** Builds Starlight sidebar groups from the documentation index order. */
function buildSidebar(titles) {
  const readme = fs.readFileSync(path.join(DOCS_SRC, "README.md"), "utf8");
  const groups = [];
  const seen = new Set();
  const reference = { label: "Reference", items: [] };
  let current = null;

  mapProseLines(readme.split("\n"), (line) => {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      current = { label: heading[1], items: [] };
      groups.push(current);
      return line;
    }
    const item = /^\s*[-*]\s+\[([^\]]+)\]\(references\/([a-z0-9-]+)\.md\)/i.exec(line);
    if (item && current) {
      const [, label, slug] = item;
      if (seen.has(slug)) return line;
      seen.add(slug);
      const entry = { label, slug: `docs/${slug}` };
      (REFERENCE_SLUGS.has(slug) ? reference.items : current.items).push(entry);
    }
    return line;
  });

  // Never orphan a page that the index forgot to link.
  for (const [slug, title] of titles) {
    if (!seen.has(slug)) reference.items.push({ label: title, slug: `docs/${slug}` });
  }

  return [
    {
      label: "Overview",
      items: [
        { label: "Documentation home", slug: "docs" },
        { label: "Why AgentLink", slug: "why-agentlink" },
      ],
    },
    ...groups.filter((g) => g.items.length > 0),
    ...(reference.items.length > 0 ? [reference] : []),
  ];
}

function copyAssets() {
  resetDir(ASSETS_OUT);
  const shotsSrc = path.join(REPO_DIR, "docs/assets/screenshots");
  const shotsOut = path.join(ASSETS_OUT, "screenshots");
  fs.mkdirSync(shotsOut, { recursive: true });
  // Only the optimized top-level captures, never originals/ or source/.
  for (const name of fs.readdirSync(shotsSrc)) {
    if (name.endsWith(".png")) {
      fs.copyFileSync(path.join(shotsSrc, name), path.join(shotsOut, name));
    }
  }

  const logo = fs.readFileSync(path.join(REPO_DIR, "media/agentlink.svg"), "utf8");
  fs.writeFileSync(path.join(ASSETS_OUT, "agentlink.svg"), logo);
  const teal = logo.replace(/fill="currentColor"/g, `fill="${BRAND}"`);
  fs.writeFileSync(path.join(ASSETS_OUT, "agentlink-teal.svg"), teal);

  fs.mkdirSync(PUBLIC_DIR, { recursive: true });
  fs.writeFileSync(path.join(PUBLIC_DIR, "favicon.svg"), teal);
  // Byte-for-byte copy: the URL of this file is AgentLink's OAuth client_id.
  fs.copyFileSync(
    path.join(REPO_DIR, "github-pages/oauth-client.json"),
    path.join(PUBLIC_DIR, "oauth-client.json"),
  );
}

function main() {
  const referenceFiles = fs
    .readdirSync(REFS_SRC)
    .filter((name) => name.endsWith(".md"))
    .sort();

  routes.set(path.join(DOCS_SRC, "README.md"), "/docs/");
  for (const name of referenceFiles) {
    routes.set(path.join(REFS_SRC, name), `/docs/${name.replace(/\.md$/, "")}/`);
  }
  routes.set(WHY_SRC, "/why-agentlink/");
  routes.set(path.join(REPO_DIR, "README.md"), "/");

  resetDir(DOCS_OUT);
  fs.rmSync(WHY_OUT, { force: true });

  writePage({
    sourceFile: path.join(DOCS_SRC, "README.md"),
    outFile: path.join(DOCS_OUT, "index.md"),
    slug: "docs",
    editable: true,
  });

  const titles = new Map();
  for (const name of referenceFiles) {
    const slug = name.replace(/\.md$/, "");
    const title = writePage({
      sourceFile: path.join(REFS_SRC, name),
      outFile: path.join(DOCS_OUT, name),
      slug,
      titleOverride: TITLE_OVERRIDES[slug],
      editable: !GENERATED_SOURCES.has(slug),
    });
    titles.set(slug, title);
  }

  writePage({
    sourceFile: WHY_SRC,
    outFile: WHY_OUT,
    slug: "why-agentlink",
    editable: true,
  });

  resetDir(GENERATED_DIR);
  fs.writeFileSync(
    path.join(GENERATED_DIR, "sidebar.json"),
    `${JSON.stringify(buildSidebar(titles), null, 2)}\n`,
  );

  copyAssets();
  console.log(`sync-docs: ${referenceFiles.length + 2} pages, sidebar, and assets generated.`);
}

main();
