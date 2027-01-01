# Release automation

AgentLink ships five independently versioned release streams from `main`:

| Unit        | Tag                | Version source                                       | Changelog                    | Release                                           |
| ----------- | ------------------ | ---------------------------------------------------- | ---------------------------- | ------------------------------------------------- |
| `vscode`    | `vX.Y.Z`           | `package.json`                                       | `CHANGELOG.md`               | Latest, 8 target VSIXs                            |
| `desktop`   | `desktop-vX.Y.Z`   | `apps/desktop/package.json`                          | `apps/desktop/CHANGELOG.md`  | Prerelease, mac arm64/x64 DMG and ZIP             |
| `cli`       | `cli-vX.Y.Z`       | `apps/cli/package.json`                              | `apps/cli/CHANGELOG.md`      | Prerelease, mac arm64 archive                     |
| `sdk`       | `sdk-vX.Y.Z`       | every `packages/*/package.json`, one matched version | `packages/core/CHANGELOG.md` | Prerelease, protocol/core/node-host               |
| `assistant` | `assistant-vX.Y.Z` | `apps/server/package.json`                           | `apps/server/CHANGELOG.md`   | Prerelease, six GHCR images and deployment assets |

Unit membership by path lives in `scripts/release-plan.mjs` (`RELEASE_UNITS`, `unitsForPath`). Assistant server changes release only Assistant; shared SDK package changes include Assistant as well as the other consumers.

## How a release is planned

After CI passes on a push to `main`, `.github/workflows/release-coordinator.yml` runs `node scripts/release-coordinator.mjs plan`:

1. For each unit, collect non-merge commits that touch its paths since its newest published tag, and the pending change files in `.release/changes/` that name it.
2. Take the largest of:
   - each commit's Conventional Commit floor: `feat` is a minor; `fix`, `perf`, `refactor`, `build`, `revert`, and unprefixed commits are a patch; `!` or a `BREAKING CHANGE:` footer is breaking; `docs`, `chore`, `ci`, `test`, and `style` release nothing;
   - each change file's bump for that unit (`major` counts as breaking);
   - the bump of a release that was prepared but never published (see below).
3. Allocate a version with `allocateVersion`:
   - 0.x units turn breaking changes into a minor, with a note.
   - 1.x+ units never cross a major boundary without an explicit intent file.
   - A higher manifest version that is still unpublished (a local reservation) is reused rather than skipped.
4. Write the plan to the job summary and the `release-plan` artifact.

The macOS tests and CLI build are in their own workflow, `.github/workflows/macos.yml`, which currently runs only when started by hand because GitHub is short of Mac runners. The coordinator does not wait for it. `desktop-release.yml` and `cli-release.yml` still run the tests on macOS before publishing, so those releases still need a Mac runner. The VS Code release does not test on macOS, so run `npm run preflight` on a Mac, or start the `macOS` workflow, after changing platform-specific code.

A unit is held when it needs a maintainer decision: a breaking change in a 1.x unit without a major intent, a manifest version below the published one, a first release without an intent, or a leftover tag that the `recover` job could not resolve. Any hold fails the run's `held-units` job, so GitHub reports it, while the other units still release.

## Change files

Agents (and people) record what ships in `.release/changes/<name>.md`, in the same commit as the change. The format is in [changes/README.md](changes/README.md): front matter with one `unit: patch|minor|major` line per affected unit, then the user-facing note.

- **Bumps per unit.** One change can be a minor for VS Code and a patch for the CLI. A change file can raise a commit's floor but not lower it, and it can release a unit on its own, for example after a `docs:` commit.
- **Notes.** When a unit releases, `apply` writes its change-file notes, newest first, as bullets under the new version heading in that unit's changelog, followed by anything written by hand under `## Unreleased`. When both are empty, it lists the commit subjects. A `major` note gets a **Breaking:** prefix.
- **Consumption.** `apply` removes the released units from each change file and deletes files with no units left, so a note for a held unit waits for that unit's own release.
- **Corrections.** Edit or delete the change file before the release. There is no override file.
- **Enforcement.** `npm run release:check` (part of `npm run lint`, so also `npm run preflight`) validates every change file and fails when a `feat:` or `fix:` commit since `origin/main` touches shipped paths without adding a change file. Add a `Release-note: none` trailer to the commit message when users have nothing to read about it. In CI on `main` there are no commits past `origin/main`, so only the file format is checked there.

Publication only happens when the repository variable `RELEASE_AUTOMATION` is `publish`, or when the workflow is dispatched manually with `mode=publish`. In that case the `prepare` job applies versions, SDK pins, and changelog entries, then fast-forwards `main` with a `chore(release): ...` commit. The per-unit workflows build that exact SHA and publish through `scripts/release-publish.mjs`: upload to a draft with `SHA256SUMS`, check the exact asset set against GitHub's SHA-256 digests, then publish. Creating the draft and the final publish call are each tried up to four times when GitHub returns a server error (HTTP 5xx); any partial draft is deleted before the draft is created again. Each unit's publish job is serialized by a concurrency group.

If a package or publish job fails after `prepare` pushed, the next passing push replans the same version: the committed `last-plan.json` still records the unpublished release, so the coordinator plans at least its bump even though its change files are gone; the manifest version is reused, the changelog section is kept rather than duplicated, and intent files are only removed once their version is published. Rerunning the failed jobs of the same coordinator run also works.

That replan cannot reuse a tag, because a tag never moves to a new release commit. If GitHub fails the final publish call after creating the tag, the unit is left with a tag and a draft release. The draft was fully verified before that call, so the coordinator's `recover` job (`scripts/release-recover.mjs`, publish mode only) publishes it before planning when the tag and the draft point at the same commit on `main` and the attached files match the draft's `SHA256SUMS` exactly. Planning then continues from that version. Otherwise the job prints a warning with the reason and the unit stays held: inspect the draft, then either publish it with `gh release edit <tag> --draft=false --latest=false` (`--latest` for a VS Code `v*` tag) or delete the draft and the tag so the version is rebuilt.

Pushes and tags made with `GITHUB_TOKEN` do not start other workflows, so the release commit does not re-trigger CI or the coordinator. The tag-triggered paths in the per-unit workflows only run for tags a maintainer pushes by hand.

## App update metadata

The VS Code, Desktop, and CLI jobs generate deterministic `agentlink-update.json` metadata after verifying binary outputs and before publication calculates `SHA256SUMS`. It records the product/version/tag/channel, actual target asset names, and declared engine requirements (including VS Code compatibility). Desktop advertises DMGs only. The metadata is checksum-covered and verified through the same immutable publication boundary as binaries; SDK publication is unchanged. Published historical releases are never modified to add it.

App update checks fetch only the public release listing and this bounded JSON asset. They do not download or install binaries. A newer release without valid compatibility metadata remains installable through existing installers, but cannot produce a compatible-update notice. Shared code under `src/updates/**` is attributed to all three app release units.

## Local VS Code builds (`npm run release`)

`npm run release` builds a VSIX with a unique `+dev.<build-id>` suffix. Add `--install` to install it into VS Code. The suffix is written only to the VSIX, so local builds do not reserve a release version or change the tracked manifests, lockfile, or release intent.

Use a bump flag only when intentionally setting a public release version:

- `--patch` reserves a numeric patch version. The coordinator reuses it or raises it to a minor.
- `--minor` or `--major` also writes `intents/vscode.json`. Commit that file with the version bump to make the target explicit. A major intent is the only way to publish a new VS Code major.

Desktop, CLI, and SDK local builds never change their versions.

## Intent files

`intents/<unit>.json` contains `{ "version": "X.Y.Z" }`. The coordinator publishes at least that version. A later release commit removes the file once that version is published. Intents are required for:

- any major release of a 1.x+ unit;
- the first release of a unit with no published tag (see `sdk-bootstrap.json`; the first SDK release needs `intents/sdk.json`).

## Repository configuration

| Kind     | Name                 | Purpose                                                              |
| -------- | -------------------- | -------------------------------------------------------------------- |
| Variable | `RELEASE_AUTOMATION` | `publish` to release on every passing push; anything else plans only |
| Setting  | Immutable releases   | Required before publishing: locks published assets and their tags    |

Dependabot commits npm updates as `build(deps)`, which releases a patch of every unit that ships the dependency, and GitHub Actions updates as `chore(deps)`, which releases nothing.

Enable immutable releases (Settings → General → Releases, or `gh api -X PUT repos/reefbarman/agentlink/immutable-releases`) before the first automated publish. The publish helper never edits a published release, but only this setting stops a later asset edit or tag move from someone else. It applies to releases published after it is turned on.

Preview a plan locally with `npm run release:plan`, and check change files and unpushed commits with `npm run release:check`.
