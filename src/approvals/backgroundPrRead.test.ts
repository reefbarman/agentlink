import { describe, expect, it } from "vitest";

import {
  backgroundPrTargets,
  parseBackgroundPrRead,
} from "./backgroundPrRead.js";

const url = "https://github.com/owner/repo/pull/123";

const noncanonicalUrls = [
  "http://github.com/owner/repo/pull/123",
  "https://github.com.example/owner/repo/pull/123",
  "https://github.com./owner/repo/pull/123",
  "https://www.github.com/owner/repo/pull/123",
  "https://github.com@other.example/owner/repo/pull/123",
  "https://user@github.com/owner/repo/pull/123",
  "https://github.com:443/owner/repo/pull/123",
  "https://github.com/owner/repo/pulls/123",
  "https://github.com/owner/repo/PULL/123",
  "https://github.com/owner/repo/issues/123",
  "https://github.com/owner/repo/pull/123/files",
  "https://github.com/owner/repo/pull/123/",
  "https://github.com/owner/repo/pull/123.patch",
  "https://github.com/owner/repo/pull/123?",
  "https://github.com/owner/repo/pull/123?tab=files",
  "https://github.com/owner/repo/pull/123#discussion",
  "https://github.com/other/../owner/repo/pull/123",
  "https://github.com/owner/../pull/123",
  "https://github.com/owner/%72epo/pull/123",
  "https://github.com/owner/repo/pull/%31%32%33",
  "https://github.com/owner/repo/pull/123é",
  "https://github.com/owner/repo/pull/0",
  "https://github.com/owner/repo/pull/0123",
  "https://github.com/owner/repo/pull/9007199254740992",
];

describe("parseBackgroundPrRead", () => {
  it.each([
    ["gh pr view 123 --repo Owner/Repo", `gh pr view ${url}`],
    ["gh pr view HTTPS://GITHUB.COM/Owner/Repo/pull/123", `gh pr view ${url}`],
    ["gh pr diff 123 -R Owner/Repo", `gh pr diff ${url}`],
    [
      "\tgh  pr\tdiff --name-only --repo OWNER/REPO 123\t",
      `gh pr diff ${url} --name-only`,
    ],
    [`gh pr diff ${url} --patch`, `gh pr diff ${url} --patch`],
    [
      "gh pr view --json headRefOid,baseRefOid,title,files,statusCheckRollup -R Owner/Repo 123",
      `gh pr view ${url} --json headRefOid,baseRefOid,title,files,statusCheckRollup`,
    ],
    [
      `gh pr view ${url} --json number,url,state`,
      `gh pr view ${url} --json number,url,state`,
    ],
  ])("rebuilds %s as a single literal github.com PR read", (input, command) => {
    const result = { target: "owner/repo#123", command };
    expect(parseBackgroundPrRead(input)).toEqual(result);
    expect(parseBackgroundPrRead(command)).toEqual(result);
  });

  it("accepts literal punctuation in valid repository names", () => {
    expect(parseBackgroundPrRead("gh pr view 9 -R My-Org/.Repo_1")).toEqual({
      target: "my-org/.repo_1#9",
      command: "gh pr view https://github.com/my-org/.repo_1/pull/9",
    });
  });

  it.each(noncanonicalUrls)("rejects URL variants: %s", (target) => {
    expect(parseBackgroundPrRead(`gh pr view ${target}`)).toBeUndefined();
  });

  it.each([
    "",
    "gh pr view",
    "gh pr view 123",
    "gh pr view --repo owner/repo",
    "gh pr view feature --repo owner/repo",
    "gh pr view 0 --repo owner/repo",
    "gh pr view +123 --repo owner/repo",
    "gh pr view -123 --repo owner/repo",
    "gh pr view 123 --repo host.example/owner/repo",
    "gh pr view 123 --repo owner/..",
    "gh pr view 123 --repo owner/.",
    "gh pr view 123 --repo owner//repo",
    "gh pr view 123 --repo -owner/repo",
    "gh pr view 123 --repo owner/repo --repo owner/repo",
    "gh pr view 123 --repo owner/repo -R other/repo",
    "gh pr view 123 456 --repo owner/repo",
    `gh pr view ${url} -R owner/repo`,
    `gh pr comment ${url}`,
    `gh pr checks ${url}`,
    `GH_HOST=other.example gh pr view ${url}`,
    `env gh pr view ${url}`,
    `command gh pr view ${url}`,
    `/usr/bin/gh pr view ${url}`,
    `gh --hostname github.com pr view ${url}`,
    `gh pr view ${url} --web`,
    `gh pr view ${url} --json`,
    `gh pr view ${url} --json title,`,
    `gh pr view ${url} --json ,title`,
    `gh pr view ${url} --json title,Title`,
    `gh pr view ${url} --json title,title`,
    `gh pr view ${url} --json title,notAField`,
    `gh pr view ${url} --json title --json files`,
    `gh pr view ${url} --json title --jq .title`,
    `gh pr view ${url} --json title --template .title`,
    `gh pr view ${url} --patch`,
    `gh pr diff ${url} --json files`,
    `gh pr diff ${url} --color never`,
    `gh pr diff ${url} --name-only --patch`,
    `gh pr diff ${url} --patch --patch`,
    `gh pr diff -- ${url}`,
  ])("rejects unsupported forms: %s", (command) => {
    expect(parseBackgroundPrRead(command)).toBeUndefined();
  });

  it.each([
    `gh pr view ${url}\n`,
    `gh pr view ${url}\r`,
    `gh pr view ${url}\v`,
    `gh pr view ${url}\0`,
    `gh pr view ${url}\u00a0`,
    `gh pr view ${url}\ntrue`,
    `gh pr view ${url}; true`,
    `gh pr view ${url} && true`,
    `gh pr view ${url} | true`,
    `gh pr view ${url} > file`,
    `gh pr view ${url} # comment`,
    `gh pr view ${url}&`,
    `gh pr view ${url}$(true)`,
    `gh pr view ${url}\`true\``,
    `gh pr view ${url}*`,
    `gh pr view "${url}"`,
    `gh pr view '${url}'`,
    `gh pr view ${url}\\\n`,
  ])("rejects shell syntax and nonliteral separators: %j", (command) => {
    expect(parseBackgroundPrRead(command)).toBeUndefined();
  });
});

describe("backgroundPrTargets", () => {
  it("extracts and deduplicates exact links and shorthand in prose", () => {
    const prose = [
      `Please review [this PR](${url}), then (My-Org/.Repo_1#9).`,
      "Also check **Other/Repo#1**, `OWNER/REPO#123` and <https://GITHUB.COM/O/R/pull/2>.",
      "Finish with ‘X/Y#7’.  ",
    ].join("\n");
    expect(backgroundPrTargets(prose)).toEqual(
      new Set([
        "owner/repo#123",
        "my-org/.repo_1#9",
        "other/repo#1",
        "o/r#2",
        "x/y#7",
      ]),
    );
  });

  it.each(noncanonicalUrls)(
    "does not extract from URL variants: %s",
    (target) => {
      expect(backgroundPrTargets(`Review (${target}).`)).toEqual(new Set());
    },
  );

  it.each([
    "#123",
    "PR 123",
    "owner/repo 123",
    "owner/repo#0",
    "owner/repo#-123",
    "owner/repo#00123",
    "owner/repo#9007199254740993",
    "owner/repo#12345678901234567",
    "owner/repo#123a",
    "owner/repo#123é",
    "owner/repo#123.0",
    "owner/repo#123#456",
    "owner/repo#123?next=yes",
    "owner/repo#123)/files",
    "owner/repo#123;other",
    "owner/repo#123:456",
    "owner/..#123",
    "_owner/repo#123",
    "éowner/repo#123",
    "prefix/owner/repo#123",
    "@owner/repo#123",
    "https://example.com/owner/repo#123",
    "https://example.com#owner/repo#123",
    `https://example.com/?next=${url}`,
    `https://example.com/(${url})`,
    `https://example.com/[PR](${url})`,
    `${url})suffix`,
  ])(
    "does not extract implicit, malformed or embedded references: %s",
    (ref) => {
      expect(backgroundPrTargets(`See ${ref} please.`)).toEqual(new Set());
    },
  );
});
