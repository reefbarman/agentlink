import { HttpError } from "./httpJson.js";
import { promises as fs } from "node:fs";
import path from "node:path";
import { planRepositories } from "./projectCatalog.js";
import { writeFileAtomic } from "./atomicFile.js";

/**
 * Owner settings per repository, in `<dataRoot>/tasks/repositories.json`:
 * the validation commands the server runs against each task's commit, and
 * the standing permission to publish its tasks. They come from the owner,
 * never from the repository's own files, so a repository cannot choose
 * what runs on the server or where it is published.
 */

export const MAX_VALIDATION_COMMANDS = 10;
export const MAX_VALIDATION_COMMAND_LENGTH = 1_000;
const MAX_REPOSITORIES = 200;
const MAX_FOLLOW_UP_ACCOUNTS = 20;
/** A GitHub login, or an app's (`name[bot]`). */
const ACCOUNT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,99}(?:\[bot\])?$/u;

/**
 * Standing permission to publish this repository's tasks: push each task's
 * commit to its own `agentlink/*` branch (never forced) and open or update
 * that task's draft pull request, with one GitHub connection. Merging, other
 * branches and labels can never be granted; comments on that pull request
 * only with `FollowUpPermission.replies`.
 */
export interface PublishPermission {
  readonly connectionId: string;
  readonly grantedAt: number;
}

/**
 * Standing permission to fix backlog tasks' pull requests without asking:
 * a failed check or a comment from one of these GitHub accounts continues
 * the task, and an approved, validated fix is pushed to the same pull
 * request. Kept only while the repository can publish and has validation
 * commands.
 */
export interface FollowUpPermission {
  readonly accounts: readonly string[];
  readonly grantedAt: number;
  /** Also comment on the pull request with how each follow-up ended. */
  readonly replies?: boolean;
}

/**
 * Standing permission to start a backlog task for each new feedback report
 * and publish its approved, validated fix as a draft pull request. Kept only
 * while the repository can publish and has validation commands.
 */
export interface TriagePermission {
  readonly grantedAt: number;
}

/**
 * Standing permission to start a backlog task for a code review finding (a
 * test, refactor, bug or performance problem), and publish its approved,
 * validated, small change as a draft pull request. Kept only while the repository can publish
 * and has validation commands.
 */
export interface FindingsPermission {
  readonly grantedAt: number;
}

/**
 * Standing permission to start a backlog task for a feature idea from the
 * owner's idea jobs, under the same conditions as feedback triage.
 */
export interface IdeasPermission {
  readonly grantedAt: number;
}

/**
 * Standing permission to review Dependabot's open pull requests: comment on
 * each one, and open a separate draft pull request when an update needs a
 * fix. Merging and approving can never be granted.
 */
export interface UpdatesPermission {
  readonly grantedAt: number;
}

/** What may start tasks without the owner. */
export type AutomaticPermission = "triage" | "findings" | "ideas" | "updates";

export interface RepositorySettings {
  /** As given, normalized: `https://host/owner/name` without `.git`. */
  readonly repository: string;
  /** Shell commands run in order in the task's clone; all must pass. */
  readonly validation: readonly string[];
  /**
   * Quicker commands run instead of `validation` before each review; all of
   * `validation` then runs once, on the reviewed commit. Kept only while
   * there are validation commands.
   */
  readonly quickValidation?: readonly string[];
  readonly publish?: PublishPermission;
  readonly followUp?: FollowUpPermission;
  readonly triage?: TriagePermission;
  readonly findings?: FindingsPermission;
  readonly ideas?: IdeasPermission;
  readonly updates?: UpdatesPermission;
  readonly updatedAt: number;
}

export interface RepositorySettingsStore {
  list(): readonly RepositorySettings[];
  get(repository: string): RepositorySettings | undefined;
  /**
   * Replace a repository's validation commands, keeping its permission. An
   * entry with neither is removed.
   */
  set(
    repository: string,
    validation: readonly string[],
    now: number,
  ): Promise<RepositorySettings | undefined>;
  /** Replace the quick checks; none removes them. Needs validation commands. */
  setQuickValidation(
    repository: string,
    commands: readonly string[],
    now: number,
  ): Promise<RepositorySettings | undefined>;
  /** Grant (with a connection) or revoke (undefined) publishing. */
  setPublish(
    repository: string,
    connectionId: string | undefined,
    now: number,
  ): Promise<RepositorySettings | undefined>;
  /**
   * Allow (with the trusted accounts) or stop (undefined) automatic
   * follow-ups. Refused without a publish permission and validation commands.
   * `replies` is kept as it was when not given.
   */
  setFollowUp(
    repository: string,
    accounts: readonly string[] | undefined,
    now: number,
    replies?: boolean,
  ): Promise<RepositorySettings | undefined>;
  /**
   * Allow or stop automatic feedback triage. Refused without a publish
   * permission and validation commands.
   */
  setTriage(
    repository: string,
    allowed: boolean,
    now: number,
  ): Promise<RepositorySettings | undefined>;
  /** The same, for building code review findings. */
  setFindings(
    repository: string,
    allowed: boolean,
    now: number,
  ): Promise<RepositorySettings | undefined>;
  /** The same, for building feature ideas. */
  setIdeas(
    repository: string,
    allowed: boolean,
    now: number,
  ): Promise<RepositorySettings | undefined>;
  /** The same, for reviewing Dependabot's pull requests. */
  setUpdates(
    repository: string,
    allowed: boolean,
    now: number,
  ): Promise<RepositorySettings | undefined>;
  /** Revoke every permission that uses this connection. */
  revokeConnection(connectionId: string, now: number): Promise<void>;
}

interface StoredSettings {
  readonly schemaVersion: 1;
  readonly repositories: readonly RepositorySettings[];
}

/** One key per repository, whatever spelling of its URL a task used. */
export function repositoryKey(repository: string): string {
  const [planned] = planRepositories([repository]);
  const url = new URL(planned!.url);
  const pathname = url.pathname
    .replace(/\/+$/u, "")
    .replace(/\.git$/iu, "")
    .toLowerCase();
  return `https://${url.host.toLowerCase()}${pathname}`;
}

/** Validate validation commands from an untrusted body. */
export function parseValidationCommands(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new HttpError(400, "validation_invalid");
  }
  const commands = value.map((entry) => {
    if (typeof entry !== "string") {
      throw new HttpError(400, "validation_invalid");
    }
    const command = entry.trim();
    if (!command || command.length > MAX_VALIDATION_COMMAND_LENGTH) {
      throw new HttpError(400, "validation_command_invalid");
    }
    return command;
  });
  if (commands.length > MAX_VALIDATION_COMMANDS) {
    throw new HttpError(400, "too_many_validation_commands");
  }
  return commands;
}

/** Validate trusted GitHub accounts from an untrusted body. */
export function parseFollowUpAccounts(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_FOLLOW_UP_ACCOUNTS) {
    throw new HttpError(400, "follow_up_accounts_invalid");
  }
  const accounts = new Map<string, string>();
  for (const entry of value) {
    const account =
      typeof entry === "string" ? entry.trim().replace(/^@/u, "") : "";
    if (!ACCOUNT_PATTERN.test(account)) {
      throw new HttpError(400, "follow_up_accounts_invalid");
    }
    accounts.set(account.toLowerCase(), account);
  }
  return [...accounts.values()];
}

function sameAccounts(a: readonly string[], b: readonly string[]): boolean {
  const key = (accounts: readonly string[]) =>
    accounts
      .map((account) => account.toLowerCase())
      .sort()
      .join();
  return key(a) === key(b);
}

export async function openRepositorySettings(options: {
  readonly file: string;
}): Promise<RepositorySettingsStore> {
  const entries = new Map<string, RepositorySettings>();
  for (const entry of await readSettings(options.file)) {
    entries.set(entry.repository, entry);
  }
  let writes: Promise<void> = Promise.resolve();
  const persist = () => {
    const content: StoredSettings = {
      schemaVersion: 1,
      repositories: [...entries.values()],
    };
    const next = writes.then(async () => {
      await fs.mkdir(path.dirname(options.file), {
        recursive: true,
        mode: 0o700,
      });
      await writeFileAtomic(
        options.file,
        `${JSON.stringify(content, null, 2)}\n`,
      );
    });
    writes = next.catch(() => undefined);
    return next;
  };
  /**
   * Apply a change to an entry, or remove it when it then holds nothing.
   * A key given as undefined is cleared; one left out stays as it was.
   */
  const store = async (
    key: string,
    now: number,
    change: Partial<Omit<RepositorySettings, "repository" | "updatedAt">>,
  ): Promise<RepositorySettings | undefined> => {
    const {
      validation = [],
      quickValidation,
      publish,
      followUp,
      triage,
      findings,
      ideas,
      updates,
    } = { ...entries.get(key), ...change };
    if (validation.length === 0 && !publish) {
      if (entries.delete(key)) await persist();
      return undefined;
    }
    if (!entries.has(key) && entries.size >= MAX_REPOSITORIES) {
      throw new HttpError(409, "repository_limit_reached");
    }
    // Losing either gate ends these permissions; restoring it asks again.
    const unattended = publish !== undefined && validation.length > 0;
    const entry: RepositorySettings = {
      repository: key,
      validation,
      ...(validation.length > 0 && quickValidation?.length
        ? { quickValidation }
        : {}),
      ...(publish ? { publish } : {}),
      ...(unattended && followUp?.accounts ? { followUp } : {}),
      ...(unattended && triage ? { triage } : {}),
      ...(unattended && findings ? { findings } : {}),
      ...(unattended && ideas ? { ideas } : {}),
      ...(unattended && updates ? { updates } : {}),
      updatedAt: now,
    };
    entries.set(key, entry);
    await persist();
    return entry;
  };
  /** Allow or stop starting backlog tasks without asking. */
  const setAutomatic = async (
    permission: AutomaticPermission,
    repository: string,
    allowed: boolean,
    now: number,
  ) => {
    const key = repositoryKey(repository);
    const current = entries.get(key);
    if (!allowed) {
      return current?.[permission]
        ? store(key, now, { [permission]: undefined })
        : current;
    }
    if (!current?.publish || current.validation.length === 0) {
      throw new HttpError(409, `${permission}_needs_publish_and_validation`);
    }
    return store(key, now, {
      [permission]: current[permission] ?? { grantedAt: now },
    });
  };
  return {
    list: () => [...entries.values()],
    get: (repository) => {
      try {
        return entries.get(repositoryKey(repository));
      } catch {
        return undefined;
      }
    },
    async set(repository, validation, now) {
      const commands = parseValidationCommands(validation);
      return store(repositoryKey(repository), now, { validation: commands });
    },
    async setQuickValidation(repository, commands, now) {
      const key = repositoryKey(repository);
      const parsed = parseValidationCommands(commands);
      const current = entries.get(key);
      if (!current?.validation.length) {
        if (parsed.length === 0) return current;
        throw new HttpError(409, "quick_validation_needs_validation");
      }
      return store(key, now, { quickValidation: parsed });
    },
    async setPublish(repository, connectionId, now) {
      const key = repositoryKey(repository);
      const current = entries.get(key);
      const publish =
        connectionId === undefined
          ? undefined
          : current?.publish?.connectionId === connectionId
            ? current.publish
            : { connectionId, grantedAt: now };
      return store(key, now, { publish });
    },
    async setFollowUp(repository, accounts, now, replies) {
      const key = repositoryKey(repository);
      const current = entries.get(key);
      if (accounts === undefined) {
        if (!current?.followUp) return current;
        return store(key, now, { followUp: undefined });
      }
      const parsed = parseFollowUpAccounts(accounts);
      if (!current?.publish || current.validation.length === 0) {
        throw new HttpError(409, "follow_up_needs_publish_and_validation");
      }
      return store(key, now, {
        followUp: {
          accounts: parsed,
          // Trusting someone else is a new grant: nothing they said before.
          grantedAt:
            current.followUp && sameAccounts(current.followUp.accounts, parsed)
              ? current.followUp.grantedAt
              : now,
          ...((replies ?? current.followUp?.replies) ? { replies: true } : {}),
        },
      });
    },
    setTriage: (repository, allowed, now) =>
      setAutomatic("triage", repository, allowed, now),
    setFindings: (repository, allowed, now) =>
      setAutomatic("findings", repository, allowed, now),
    setIdeas: (repository, allowed, now) =>
      setAutomatic("ideas", repository, allowed, now),
    setUpdates: (repository, allowed, now) =>
      setAutomatic("updates", repository, allowed, now),
    async revokeConnection(connectionId, now) {
      // Collected first: storing changes the map being read.
      const granted = Array.from(entries.values()).filter(
        (entry) => entry.publish?.connectionId === connectionId,
      );
      for (const entry of granted) {
        await store(entry.repository, now, { publish: undefined });
      }
    },
  };
}

async function readSettings(file: string): Promise<RepositorySettings[]> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  let parsed: Partial<StoredSettings> | undefined;
  try {
    parsed = JSON.parse(raw) as Partial<StoredSettings>;
  } catch {
    parsed = undefined;
  }
  const valid =
    parsed?.schemaVersion === 1 &&
    Array.isArray(parsed.repositories) &&
    parsed.repositories.every(
      (entry) =>
        typeof entry?.repository === "string" &&
        Array.isArray(entry.validation) &&
        entry.validation.every(
          (command: unknown) => typeof command === "string",
        ) &&
        (entry.quickValidation === undefined ||
          (Array.isArray(entry.quickValidation) &&
            entry.quickValidation.every(
              (command: unknown) => typeof command === "string",
            ))) &&
        (entry.publish === undefined ||
          (typeof entry.publish?.connectionId === "string" &&
            typeof entry.publish.grantedAt === "number")) &&
        (entry.followUp === undefined ||
          (Array.isArray(entry.followUp?.accounts) &&
            entry.followUp.accounts.every(
              (account: unknown) => typeof account === "string",
            ) &&
            typeof entry.followUp.grantedAt === "number" &&
            (entry.followUp.replies === undefined ||
              typeof entry.followUp.replies === "boolean"))) &&
        (entry.triage === undefined ||
          typeof entry.triage?.grantedAt === "number") &&
        (entry.findings === undefined ||
          typeof entry.findings?.grantedAt === "number") &&
        (entry.ideas === undefined ||
          typeof entry.ideas?.grantedAt === "number") &&
        (entry.updates === undefined ||
          typeof entry.updates?.grantedAt === "number") &&
        typeof entry.updatedAt === "number",
    );
  if (!valid) {
    throw new Error(
      `Repository settings are unreadable: ${file}. Fix or remove it (removing forgets every repository's validation commands).`,
    );
  }
  return [...parsed!.repositories!];
}
