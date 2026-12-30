import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { canonicalizePath } from "./canonicalPath.js";

/**
 * Approved edit proposals saved when a save participant rewrote far more of a
 * file than the reviewed edit. write_file's `restore_file` accepts only paths
 * recorded here, for the same target file and with unchanged content, so a
 * restore always replays the exact text that was previously approved.
 */
export const APPROVED_PROPOSAL_DIR_PREFIX = "agentlink-proposals-";

const MAX_TRACKED_PROPOSALS = 32;
const MAX_PROPOSAL_BYTES = 8 * 1024 * 1024;

// Keep concurrent delegated edits isolated across review and save callbacks.
const delegatedSession = new AsyncLocalStorage<string>();

export function withDelegatedProposalSession<T>(
  sessionId: string,
  run: () => T,
): T {
  return delegatedSession.run(sessionId, run);
}

interface ApprovedProposalRecord {
  delegatedSessionId: string | undefined;
  targetPath: string;
  sha256: string;
}

const proposals = new Map<string, ApprovedProposalRecord>();
let proposalDir: Promise<string> | undefined;

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

async function getProposalDir(): Promise<string> {
  proposalDir ??= fs
    .mkdtemp(path.join(os.tmpdir(), APPROVED_PROPOSAL_DIR_PREFIX))
    .catch((error: unknown) => {
      proposalDir = undefined;
      throw error;
    });
  return proposalDir;
}

/**
 * Save the approved content for `targetPath`. Returns the artifact path, or
 * undefined when the content is too large or cannot be written.
 */
export async function saveApprovedProposal(
  targetPath: string,
  content: string,
): Promise<string | undefined> {
  if (Buffer.byteLength(content, "utf8") > MAX_PROPOSAL_BYTES) return undefined;
  try {
    const dir = await getProposalDir();
    const name = `${path.basename(targetPath)}.${randomBytes(6).toString("hex")}.approved`;
    const artifactPath = path.join(dir, name);
    await fs.writeFile(artifactPath, content, { encoding: "utf8", flag: "wx" });
    proposals.set(canonicalizePath(artifactPath), {
      delegatedSessionId: delegatedSession.getStore(),
      targetPath: canonicalizePath(targetPath),
      sha256: sha256(content),
    });
    while (proposals.size > MAX_TRACKED_PROPOSALS) {
      const oldest = proposals.keys().next().value!;
      proposals.delete(oldest);
      await fs.rm(oldest, { force: true }).catch(() => undefined);
    }
    return artifactPath;
  } catch {
    return undefined;
  }
}

export type ApprovedProposalReadResult =
  | { ok: true; content: string }
  | {
      ok: false;
      reason:
        | "restore_file_unknown"
        | "restore_file_target_mismatch"
        | "restore_file_changed";
      error: string;
    };

/** Read a recorded approved proposal for `targetPath`, verifying its hash. */
export async function readApprovedProposal(
  artifactPath: string,
  targetPath: string,
): Promise<ApprovedProposalReadResult> {
  const record = proposals.get(canonicalizePath(artifactPath));
  const sessionId = delegatedSession.getStore();
  if (
    !record ||
    (sessionId !== undefined && record.delegatedSessionId !== sessionId)
  ) {
    return {
      ok: false,
      reason: "restore_file_unknown",
      error:
        sessionId !== undefined
          ? "restore_file must be an approved_proposal_file returned by an earlier edit in this agent's own session. If another session made the edit, ask that session to restore it."
          : "restore_file must be an approved_proposal_file returned by an earlier edit in this VS Code window.",
    };
  }
  if (record.targetPath !== canonicalizePath(targetPath)) {
    return {
      ok: false,
      reason: "restore_file_target_mismatch",
      error:
        "restore_file holds the approved proposal for a different file; pass the path it was created for.",
    };
  }
  const content = await fs
    .readFile(artifactPath, "utf8")
    .catch(() => undefined);
  if (content === undefined || sha256(content) !== record.sha256) {
    return {
      ok: false,
      reason: "restore_file_changed",
      error:
        "restore_file is missing or no longer matches the approved proposal it recorded.",
    };
  }
  return { ok: true, content };
}

/** Test-only reset of recorded proposals. */
export function resetApprovedProposalsForTests(): void {
  proposals.clear();
  proposalDir = undefined;
}
