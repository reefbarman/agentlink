# Release change files

Every change that ships adds one Markdown file here, in the same commit as the change. The release coordinator turns these files into version bumps and changelog entries. See [../README.md](../README.md) for how releases are planned.

Name the file after the change, for example `mcp-cimd-client-id.md`:

```markdown
---
vscode: minor
desktop: minor
cli: patch
---

MCP sign-in now works on authorization servers that have turned off Dynamic Client Registration. Before, sign-in failed with "registration not supported".
```

- **Front matter:** one `unit: bump` line per release unit the change affects. Units are `vscode`, `desktop`, `cli`, `sdk`, and `assistant`. Bumps are `patch` (fixes and internal changes users can notice), `minor` (new capability), or `major` (existing users must change something).
- **Body:** the user-facing release note, written for that product's users: what changed and, for fixes, what happened before. It becomes a bullet in each listed unit's `CHANGELOG.md`. Write separate files when units need different wording.
- **Breaking changes:** `major` releases 0.x units as a minor with a **Breaking:** note. A 1.x unit (VS Code) also needs `.release/intents/vscode.json` to cross a major version.

A `feat:` or `fix:` commit that touches shipped code fails `npm run lint` (and so `npm run preflight`) without a change file. When users have nothing to read about it, add a `Release-note: none` trailer to the commit message instead. `docs:`, `chore:`, `ci:`, `test:`, and `style:` commits release nothing unless a change file says so.

Edit or delete a pending file to correct a bump or note before it releases. When a unit releases, the coordinator removes it from each file and deletes files with no units left.
