const GITHUB_URL_PREFIX = "https://github.com/";
const OWNER = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?";
const REPOSITORY = `${OWNER}/[A-Za-z0-9_.-]{1,100}`;
const PR_NUMBER = "[1-9][0-9]{0,15}";
const REPOSITORY_PATTERN = new RegExp(`^${REPOSITORY}$`);
const PR_NUMBER_PATTERN = new RegExp(`^${PR_NUMBER}$`);
const PR_URL_PATH = new RegExp(`^(${REPOSITORY})/pull/(${PR_NUMBER})$`);
const PR_SHORTHAND = new RegExp(`^(${REPOSITORY})#(${PR_NUMBER})$`);

const VIEW_FIELDS = new Set([
  "additions",
  "author",
  "baseRefName",
  "baseRefOid",
  "body",
  "changedFiles",
  "deletions",
  "files",
  "headRefName",
  "headRefOid",
  "isCrossRepository",
  "isDraft",
  "mergeStateStatus",
  "mergeable",
  "number",
  "reviewDecision",
  "state",
  "statusCheckRollup",
  "title",
  "url",
]);

export const backgroundPrViewFields = [...VIEW_FIELDS].join(",");

function canonicalTarget(
  repository: string,
  number: string,
): string | undefined {
  const name = repository.slice(repository.indexOf("/") + 1);
  if (
    !REPOSITORY_PATTERN.test(repository) ||
    name === "." ||
    name === ".." ||
    !PR_NUMBER_PATTERN.test(number) ||
    !Number.isSafeInteger(Number(number))
  )
    return undefined;

  return `${repository.toLowerCase()}#${number}`;
}

function urlTarget(url: string): string | undefined {
  // Match the original spelling rather than letting a URL parser normalise
  // ports, encoded characters, or dot segments into an allowed URL.
  if (!url.toLowerCase().startsWith(GITHUB_URL_PREFIX)) return undefined;
  const match = PR_URL_PATH.exec(url.slice(GITHUB_URL_PREFIX.length));
  if (!match) return undefined;
  return canonicalTarget(match[1]!, match[2]!);
}

/** Parse only the literal gh PR reads that can be rebuilt with an explicit host. */
export function parseBackgroundPrRead(
  command: string,
): { target: string; command: string } | undefined {
  // No shell interpretation, even of quoting or escaping. Only the validated
  // tokens below can contribute to the command that will actually be run.
  if (/[^A-Za-z0-9 \t:/.,_-]/.test(command)) return undefined;
  const words = command.match(/[^ \t]+/g);
  if (!words || words[0] !== "gh" || words[1] !== "pr") return undefined;
  const action = words[2];
  if (action !== "view" && action !== "diff") return undefined;

  let repository: string | undefined;
  let pr: string | undefined;
  let jsonFields: string[] | undefined;
  let diffOption: string | undefined;
  for (let i = 3; i < words.length; i++) {
    const word = words[i]!;
    if (word === "--repo" || word === "-R") {
      if (repository !== undefined) return undefined;
      repository = words[++i];
      if (!repository || !REPOSITORY_PATTERN.test(repository)) return undefined;
    } else if (action === "view" && word === "--json") {
      if (jsonFields) return undefined;
      jsonFields = words[++i]?.split(",");
      if (
        !jsonFields ||
        jsonFields.some((field) => !VIEW_FIELDS.has(field)) ||
        new Set(jsonFields).size !== jsonFields.length
      )
        return undefined;
    } else if (
      action === "diff" &&
      (word === "--name-only" || word === "--patch")
    ) {
      if (diffOption) return undefined;
      diffOption = word;
    } else if (!word.startsWith("-") && pr === undefined) {
      pr = word;
    } else {
      return undefined;
    }
  }

  if (pr === undefined) return undefined;
  const target = repository ? canonicalTarget(repository, pr) : urlTarget(pr);
  if (!target) return undefined;

  const [repo, number] = target.split("#");
  const args = [
    "gh",
    "pr",
    action,
    `${GITHUB_URL_PREFIX}${repo}/pull/${number}`,
  ];
  if (jsonFields) args.push("--json", jsonFields.join(","));
  if (diffOption) args.push(diffOption);
  return { target, command: args.join(" ") };
}

// Delimiters are explicit so a path, email address, longer number, or URL
// query/fragment cannot grant scope by containing a PR-shaped substring.
const PROSE_START = "(?:^|\\s)[([{<\"'`“‘]*(?:\\[[^\\[\\]\\r\\n]*\\]\\()?";
const PROSE_CLOSERS = "[)\\]}>\"'`”’]*";
const PROSE_END = `(?:\\*{1,2})?${PROSE_CLOSERS}(?:[.,;:!]+${PROSE_CLOSERS})?(?:$|\\s)`;
const PROSE_TARGET = new RegExp(
  `${PROSE_START}(?:\\*{1,2})?(https://github\\.com/${REPOSITORY}/pull/${PR_NUMBER}|${REPOSITORY}#${PR_NUMBER})(?=${PROSE_END})`,
  "gi",
);

/** Extract explicit github.com PR identities, without interpreting the prose as authorisation. */
export function backgroundPrTargets(text: string): Set<string> {
  const targets = new Set<string>();
  for (const match of text.matchAll(PROSE_TARGET)) {
    const ref = match[1]!;
    const shorthand = PR_SHORTHAND.exec(ref);
    const target = shorthand
      ? canonicalTarget(shorthand[1]!, shorthand[2]!)
      : urlTarget(ref);
    if (target) targets.add(target);
  }
  return targets;
}
