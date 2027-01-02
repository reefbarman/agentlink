import { Dialog, errorText, requestJson } from "./AssistantProjects";
import { useEffect, useRef, useState } from "preact/hooks";

/**
 * GitHub for the AgentLink Assistant's coding tasks: the accounts tasks
 * publish with (connected through the GitHub App's device code, as the app's
 * own bot, or with a fine-grained token), and per repository the validation
 * commands the server runs and which connection may publish its tasks. This
 * page sends a pasted token or key once; the server never sends one back.
 */

type ConnectionKind = "app" | "token" | "bot";

const KIND_LABELS: Record<ConnectionKind, string> = {
  app: "GitHub App",
  token: "Fine-grained token",
  bot: "GitHub App bot",
};

export type ConnectionStatus =
  | {
      status: "pending";
      userCode: string;
      verificationUri: string;
      expiresAt: number;
    }
  | {
      status: "connected";
      kind: ConnectionKind;
      login: string;
      signedIn: boolean;
    }
  | { status: "denied" | "expired" | "missing" }
  | { status: "failed" | "unavailable"; error: string };

export interface GitHubConnection {
  id: string;
  kind: ConnectionKind;
  login?: string;
  commitName: string;
  commitEmail: string;
}

interface GitHubInfo {
  configured: boolean;
  available: boolean;
  deviceFlow: boolean;
  connections: { connection: GitHubConnection; status: ConnectionStatus }[];
}

export interface RepositorySettings {
  repository: string;
  validation: string[];
  publish?: { connectionId: string; grantedAt: number };
  followUp?: { accounts: string[]; grantedAt: number; replies?: boolean };
  triage?: { grantedAt: number };
  findings?: { grantedAt: number };
  ideas?: { grantedAt: number };
  updates?: { grantedAt: number };
}

/** The improvement backlog is only about AgentLink. */
const BACKLOG_REPOSITORY =
  /^https:\/\/github\.com\/reefbarman\/agentlink(?:\.git)?\/?$/iu;

type PendingSignIn = {
  connectionId: string;
  userCode: string;
  verificationUri: string;
};

/** What a connection's status means for the owner, in a few words. */
export function connectionStatusLabel(status: ConnectionStatus): {
  text: string;
  tone: "ok" | "warn" | "bad" | "busy" | "muted";
} {
  switch (status.status) {
    case "connected":
      if (status.kind === "bot") {
        return status.signedIn
          ? { text: `Acts as @${status.login}`, tone: "ok" }
          : { text: "The publisher has no GitHub App client ID", tone: "warn" };
      }
      return status.signedIn
        ? { text: `Signed in as @${status.login}`, tone: "ok" }
        : { text: "Signed out: sign in again", tone: "warn" };
    case "pending":
      return { text: "Waiting for you to enter the code", tone: "busy" };
    case "denied":
      return { text: "Sign-in was declined", tone: "bad" };
    case "expired":
      return { text: "The code expired: sign in again", tone: "warn" };
    case "missing":
      return { text: "Not signed in", tone: "warn" };
    case "unavailable":
      return { text: "Publisher not reachable", tone: "muted" };
    case "failed":
      return { text: "Sign-in failed", tone: "bad" };
  }
}

/** One command per line, blank lines dropped. */
export function parseCommands(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export function GitHubPanel({
  onClose,
  pollMs = 5_000,
}: {
  onClose: () => void;
  pollMs?: number;
}) {
  const [info, setInfo] = useState<GitHubInfo | null>(null);
  const [repositories, setRepositories] = useState<RepositorySettings[]>([]);
  const [view, setView] = useState<
    | { kind: "list" }
    | { kind: "connect" }
    | { kind: "bot"; connection: GitHubConnection }
    | { kind: "repository"; settings: RepositorySettings | null }
  >({ kind: "list" });
  const [signIn, setSignIn] = useState<PendingSignIn | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      requestJson<GitHubInfo>("/api/github"),
      requestJson<{ repositories: RepositorySettings[] }>(
        "/api/tasks/repositories",
      ),
    ]).then(
      ([github, settings]) => {
        if (cancelled) return;
        setInfo(github);
        setRepositories(settings.repositories);
      },
      (caught: unknown) => {
        if (!cancelled) setError(errorText(caught));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [reloads]);

  // While a code is shown, follow the sign-in until GitHub answers.
  useEffect(() => {
    if (!signIn) return undefined;
    const timer = setInterval(() => {
      requestJson<{ status: ConnectionStatus }>(
        `/api/github/connections/${encodeURIComponent(signIn.connectionId)}`,
      ).then(
        ({ status }) => {
          if (status.status === "pending") return;
          setSignIn(null);
          setNotice(
            status.status === "connected"
              ? `Connected as @${status.login}.`
              : connectionStatusLabel(status).text,
          );
          setReloads((count) => count + 1);
        },
        () => undefined,
      );
    }, pollMs);
    return () => clearInterval(timer);
  }, [signIn, pollMs]);

  const act = async (key: string, action: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await action();
      setReloads((count) => count + 1);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(null);
    }
  };

  const startSignIn = (connectionId: string, status: ConnectionStatus) => {
    if (status.status === "pending") {
      setSignIn({
        connectionId,
        userCode: status.userCode,
        verificationUri: status.verificationUri,
      });
    }
  };

  const connections = info?.connections ?? [];
  const connectionName = (id: string | undefined) => {
    const entry = connections.find((item) => item.connection.id === id);
    if (!entry) return "an unknown connection";
    return entry.connection.login
      ? `@${entry.connection.login}`
      : entry.connection.commitName;
  };

  if (view.kind === "connect") {
    return (
      <Dialog title="Connect GitHub" onClose={onClose} wide>
        <ConnectForm
          deviceFlow={info?.deviceFlow ?? false}
          onCancel={() => setView({ kind: "list" })}
          onConnected={(connectionId, status) => {
            setView({ kind: "list" });
            startSignIn(connectionId, status);
            if (status.status === "connected") {
              setNotice(`Connected as @${status.login}.`);
            }
            setReloads((count) => count + 1);
          }}
        />
      </Dialog>
    );
  }

  if (view.kind === "bot") {
    return (
      <Dialog title="Use the app's bot" onClose={onClose} wide>
        <BotForm
          connection={view.connection}
          used={repositories.filter(
            (settings) => settings.publish?.connectionId === view.connection.id,
          )}
          onCancel={() => setView({ kind: "list" })}
          onSaved={(login) => {
            setView({ kind: "list" });
            setNotice(`Now acts as @${login}.`);
            setReloads((count) => count + 1);
          }}
        />
      </Dialog>
    );
  }

  if (view.kind === "repository") {
    return (
      <Dialog
        title={view.settings ? "Repository" : "Add a repository"}
        onClose={onClose}
        wide
      >
        <RepositoryForm
          settings={view.settings}
          connections={connections.map((entry) => entry.connection)}
          onCancel={() => setView({ kind: "list" })}
          onSaved={() => {
            setView({ kind: "list" });
            setReloads((count) => count + 1);
          }}
        />
      </Dialog>
    );
  }

  return (
    <Dialog
      title="GitHub"
      onClose={onClose}
      wide
      actions={
        <button
          type="button"
          class="assistant-panel-action primary"
          disabled={!info?.configured || !info.available}
          onClick={() => setView({ kind: "connect" })}
        >
          <i class="codicon codicon-add" aria-hidden="true" /> Connect GitHub
        </button>
      }
    >
      {error && (
        <p class="assistant-project-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p class="assistant-project-hint" role="status">
          {notice}
        </p>
      )}
      {signIn && (
        <div class="assistant-github-code" role="status">
          <p>
            Enter this code at{" "}
            <a href={signIn.verificationUri} target="_blank" rel="noreferrer">
              {signIn.verificationUri.replace(/^https:\/\//u, "")}
            </a>{" "}
            and approve AgentLink Assistant:
          </p>
          <code aria-label="GitHub code">{signIn.userCode}</code>
          <p class="assistant-project-hint">
            This updates by itself once GitHub confirms.
          </p>
        </div>
      )}
      {!info ? (
        <p class="assistant-project-hint">{error ? "" : "Loading…"}</p>
      ) : (
        <>
          {!info.configured ? (
            <p class="assistant-project-hint">
              Publishing is not set up on this server. Add the publisher (see
              "Publishing tasks to GitHub" in the server README) to connect
              GitHub and open pull requests.
            </p>
          ) : !info.available ? (
            <p class="assistant-project-error" role="alert">
              The publisher is not reachable, so GitHub cannot be connected
              right now.
            </p>
          ) : null}
          <section class="assistant-inbox-group">
            <h3>Connections</h3>
            {connections.length === 0 ? (
              <p class="assistant-project-hint">
                No GitHub accounts yet. A connection is one account, and the
                name and email its task commits credit as co-author.
              </p>
            ) : (
              <ul class="assistant-job-list">
                {connections.map(({ connection, status }) => {
                  const label = connectionStatusLabel(status);
                  const needsSignIn =
                    status.status !== "pending" &&
                    !(status.status === "connected" && status.signedIn);
                  return (
                    <li class="assistant-job" key={connection.id}>
                      <div class="assistant-job-main">
                        <strong>
                          {connection.login
                            ? `@${connection.login}`
                            : connection.commitName}
                        </strong>
                        <span class="assistant-job-meta">
                          <span
                            class={`assistant-run-status tone-${label.tone}`}
                          >
                            {label.text}
                          </span>
                          {" · "}
                          {KIND_LABELS[connection.kind]}
                        </span>
                        <span class="assistant-job-meta">
                          Commits credit {connection.commitName} &lt;
                          {connection.commitEmail}&gt;
                        </span>
                      </div>
                      <div class="assistant-job-actions">
                        {needsSignIn && info.deviceFlow && (
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() =>
                              void act(connection.id, async () => {
                                const result = await requestJson<{
                                  status: ConnectionStatus;
                                }>(
                                  `/api/github/connections/${encodeURIComponent(connection.id)}/device`,
                                  { method: "POST" },
                                );
                                startSignIn(connection.id, result.status);
                              })
                            }
                          >
                            <i
                              class="codicon codicon-sign-in"
                              aria-hidden="true"
                            />{" "}
                            Sign in again
                          </button>
                        )}
                        {connection.kind === "app" && info.deviceFlow && (
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => setView({ kind: "bot", connection })}
                          >
                            <i
                              class="codicon codicon-robot"
                              aria-hidden="true"
                            />{" "}
                            Use its bot
                          </button>
                        )}
                        <button
                          type="button"
                          class="icon-button"
                          aria-label={`Remove ${connection.login ? `@${connection.login}` : connection.commitName}`}
                          title="Remove (revokes the repositories that use it)"
                          disabled={busy !== null}
                          onClick={() =>
                            void act(connection.id, () =>
                              requestJson(
                                `/api/github/connections/${encodeURIComponent(connection.id)}`,
                                { method: "DELETE" },
                              ),
                            )
                          }
                        >
                          <i class="codicon codicon-trash" aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          {info.configured && (
            <ReachableRepositories
              revision={reloads}
              connectionName={connectionName}
            />
          )}
          <section class="assistant-inbox-group">
            <h3>
              Repository settings
              <button
                type="button"
                class="assistant-panel-action"
                onClick={() => setView({ kind: "repository", settings: null })}
              >
                <i class="codicon codicon-add" aria-hidden="true" /> Add
              </button>
            </h3>
            {repositories.length === 0 ? (
              <p class="assistant-project-hint">
                No repository settings yet. Add one to set the commands every
                task's commit must pass, and whether its tasks may be published
                as draft pull requests.
              </p>
            ) : (
              <ul class="assistant-job-list">
                {repositories.map((settings) => (
                  <li class="assistant-job" key={settings.repository}>
                    <div class="assistant-job-main">
                      <strong>
                        {settings.repository.replace(/^https:\/\//u, "")}
                      </strong>
                      <span class="assistant-job-meta">
                        {settings.validation.length === 0
                          ? "No validation commands"
                          : `${settings.validation.length} validation command${settings.validation.length === 1 ? "" : "s"}`}
                        {" · "}
                        {settings.publish
                          ? `Publishes draft PRs as ${connectionName(settings.publish.connectionId)}`
                          : "Not published"}
                        {settings.followUp && " · Fixes its PRs automatically"}
                        {settings.triage && " · Triages feedback automatically"}
                        {settings.findings &&
                          " · Builds code review findings automatically"}
                        {settings.ideas &&
                          " · Builds feature ideas automatically"}
                        {settings.updates && " · Reviews Dependabot PRs"}
                      </span>
                    </div>
                    <div class="assistant-job-actions">
                      <button
                        type="button"
                        onClick={() =>
                          setView({ kind: "repository", settings })
                        }
                      >
                        <i class="codicon codicon-edit" aria-hidden="true" />{" "}
                        Edit
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </Dialog>
  );
}

/** Where the owner chooses which repositories the GitHub App can reach. */
export const GITHUB_APP_INSTALLATIONS_URL =
  "https://github.com/settings/installations";
const MAX_SHOWN_REPOSITORIES = 50;

export interface ReachableRepository {
  repository: string;
  fullName: string;
  private?: boolean;
  archived?: boolean;
  description?: string;
  connectionIds: string[];
  projectIds?: string[];
}

export interface RepositoryDirectoryList {
  publisherConfigured: boolean;
  fetchedAt?: number;
  connections: {
    id: string;
    login?: string;
    status: "ok" | "failed";
    error?: string;
    repositories: number;
    truncated?: boolean;
  }[];
  repositories: ReachableRepository[];
}

/** Repositories whose name or description has every word of `filter`. */
export function filterRepositories(
  repositories: readonly ReachableRepository[],
  filter: string,
): ReachableRepository[] {
  const words = filter.toLowerCase().split(/\s+/u).filter(Boolean);
  return repositories.filter((entry) => {
    const text = `${entry.fullName} ${entry.description ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/**
 * What the Assistant can find: every repository the connections reach
 * (the GitHub App's installations), with which account reaches each.
 */
function ReachableRepositories({
  revision,
  connectionName,
}: {
  revision: number;
  connectionName: (id: string | undefined) => string;
}) {
  const [list, setList] = useState<RepositoryDirectoryList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState("");

  const load = (refresh: boolean) =>
    requestJson<RepositoryDirectoryList>(
      `/api/github/repositories${refresh ? "?refresh=1" : ""}`,
    );

  useEffect(() => {
    let cancelled = false;
    load(false).then(
      (body) => {
        if (!cancelled) setList(body);
      },
      (caught: unknown) => {
        if (!cancelled) setError(errorText(caught));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [revision]);

  const refresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      setList(await load(true));
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setRefreshing(false);
    }
  };

  const reached = (list?.repositories ?? []).filter(
    (entry) => entry.connectionIds.length > 0,
  );
  const matching = filterRepositories(reached, filter);
  const problems = (list?.connections ?? []).filter(
    (connection) => connection.status === "failed",
  );

  return (
    <section class="assistant-inbox-group">
      <h3>
        Repositories the Assistant can reach
        <button
          type="button"
          class="assistant-panel-action"
          disabled={refreshing}
          onClick={() => void refresh()}
        >
          <i class="codicon codicon-refresh" aria-hidden="true" />{" "}
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </h3>
      {error && <p class="assistant-project-error">{error}</p>}
      {problems.map((connection) => (
        <p class="assistant-project-error" key={connection.id}>
          {connection.login ? `@${connection.login}` : "A connection"}:{" "}
          {connection.error === "connection_signed_out"
            ? "signed out, so its repositories cannot be listed. Sign it in again above."
            : `its repositories could not be listed (${connection.error ?? "unknown error"}).`}
        </p>
      ))}
      {!list ? (
        <p class="assistant-project-hint">{error ? "" : "Loading…"}</p>
      ) : reached.length === 0 ? (
        <p class="assistant-project-hint">
          None yet. Chats find repositories here, private ones included. Choose
          which ones at{" "}
          <a
            href={GITHUB_APP_INSTALLATIONS_URL}
            target="_blank"
            rel="noreferrer"
          >
            github.com/settings/installations
          </a>{" "}
          (AgentLink Assistant → Configure), then Refresh.
        </p>
      ) : (
        <>
          <p class="assistant-project-hint">
            Chats find these by name, so you can ask for work on any of them.
            Add more at{" "}
            <a
              href={GITHUB_APP_INSTALLATIONS_URL}
              target="_blank"
              rel="noreferrer"
            >
              github.com/settings/installations
            </a>
            .
          </p>
          {reached.length > 8 && (
            <input
              class="assistant-github-filter"
              type="search"
              aria-label="Filter repositories"
              placeholder="Filter repositories"
              value={filter}
              onInput={(event) => setFilter(event.currentTarget.value)}
            />
          )}
          <ul class="assistant-job-list">
            {matching.slice(0, MAX_SHOWN_REPOSITORIES).map((entry) => (
              <li class="assistant-job" key={entry.repository}>
                <div class="assistant-job-main">
                  <strong>
                    <a href={entry.repository} target="_blank" rel="noreferrer">
                      {entry.fullName}
                    </a>
                  </strong>
                  <span class="assistant-job-meta">
                    {entry.private ? "Private" : "Public"}
                    {entry.archived ? " · Archived" : ""}
                    {" · "}
                    {entry.connectionIds.map(connectionName).join(", ")}
                    {entry.description ? ` · ${entry.description}` : ""}
                  </span>
                </div>
              </li>
            ))}
          </ul>
          {matching.length > MAX_SHOWN_REPOSITORIES && (
            <p class="assistant-project-hint">
              {matching.length - MAX_SHOWN_REPOSITORIES} more; filter to find
              them.
            </p>
          )}
          {matching.length === 0 && (
            <p class="assistant-project-hint">No repository matches.</p>
          )}
        </>
      )}
    </section>
  );
}

/**
 * The GitHub App's private key, read from the file GitHub downloads. `onKey`
 * gets the chosen file's key, or "" while there is none (also once hidden).
 */
function PrivateKeyField({ onKey }: { onKey: (key: string) => void }) {
  const latest = useRef(0);
  useEffect(
    () => () => {
      latest.current += 1;
      onKey("");
    },
    [],
  );
  const read = (file: File | undefined) => {
    latest.current += 1;
    const mine = latest.current;
    onKey("");
    file?.text().then(
      (key) => {
        // Another file was chosen, or none, while this one was read.
        if (latest.current === mine) onKey(key);
      },
      () => undefined,
    );
  };
  return (
    <label>
      <span>
        Private key (.pem). Create one on the app's page at{" "}
        <a
          href="https://github.com/settings/apps"
          target="_blank"
          rel="noreferrer"
        >
          github.com/settings/apps
        </a>
        , under Private keys
      </span>
      <input
        type="file"
        accept=".pem"
        aria-label="Private key"
        onChange={(event) => read(event.currentTarget.files?.[0])}
      />
    </label>
  );
}

/** Make an account's connection act as the app's bot instead. */
function BotForm({
  connection,
  used,
  onCancel,
  onSaved,
}: {
  connection: GitHubConnection;
  /** The repositories that publish with it now. */
  used: RepositorySettings[];
  onCancel: () => void;
  onSaved: (login: string) => void;
}) {
  const [privateKey, setPrivateKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: Event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { status } = await requestJson<{ status: ConnectionStatus }>(
        `/api/github/connections/${encodeURIComponent(connection.id)}/key`,
        { method: "PUT", body: { privateKey } },
      );
      onSaved(status.status === "connected" ? status.login : "the app's bot");
    } catch (caught) {
      setError(errorText(caught));
      setBusy(false);
    }
  };

  return (
    <form class="assistant-project-form" onSubmit={submit}>
      <p class="assistant-project-hint">
        Pushes and pull requests will come from the GitHub App's own bot instead
        of @{connection.login ?? "your account"}, on the repositories the app is
        installed on. Commits still credit {connection.commitName} as co-author.
      </p>
      {used.length > 0 && (
        <p class="assistant-project-hint">
          This changes every repository that publishes with this connection:{" "}
          {used
            .map((settings) =>
              settings.repository.replace(/^https:\/\/github\.com\//u, ""),
            )
            .join(", ")}
          .
        </p>
      )}
      <PrivateKeyField onKey={setPrivateKey} />
      <p class="assistant-project-hint">
        The key is sent once to the publisher, which keeps it encrypted. Delete
        the downloaded file afterwards.
      </p>
      {error && (
        <div class="assistant-project-error" role="alert">
          <p>{error}</p>
        </div>
      )}
      <footer>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button class="primary" type="submit" disabled={busy || !privateKey}>
          {busy ? "Checking…" : "Use the bot"}
        </button>
      </footer>
    </form>
  );
}

function ConnectForm({
  deviceFlow,
  onCancel,
  onConnected,
}: {
  deviceFlow: boolean;
  onCancel: () => void;
  onConnected: (connectionId: string, status: ConnectionStatus) => void;
}) {
  const [method, setMethod] = useState<"device" | "token" | "bot">(
    deviceFlow ? "device" : "token",
  );
  const [commitName, setCommitName] = useState("");
  const [commitEmail, setCommitEmail] = useState("");
  const [token, setToken] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: Event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await requestJson<{
        connection: GitHubConnection;
        status: ConnectionStatus;
      }>("/api/github/connections", {
        method: "POST",
        body: {
          method,
          commitName,
          commitEmail,
          ...(method === "token" ? { token } : {}),
          ...(method === "bot" ? { privateKey } : {}),
        },
      });
      // The token or key is not kept on this page once sent.
      setToken("");
      setPrivateKey("");
      onConnected(result.connection.id, result.status);
    } catch (caught) {
      setError(errorText(caught));
      setBusy(false);
    }
  };

  return (
    <form class="assistant-project-form" onSubmit={submit}>
      <p class="assistant-project-hint">
        Task commits are written by AgentLink Assistant and credit this person
        as co-author. Use the name and email of the GitHub account you connect.
      </p>
      <div class="assistant-project-row">
        <label>
          <span>Name</span>
          <input
            value={commitName}
            maxLength={100}
            autoComplete="name"
            onInput={(event) => setCommitName(event.currentTarget.value)}
          />
        </label>
        <label>
          <span>Email</span>
          <input
            type="email"
            value={commitEmail}
            maxLength={254}
            autoComplete="email"
            onInput={(event) => setCommitEmail(event.currentTarget.value)}
          />
        </label>
      </div>
      <fieldset>
        <legend>Sign in with</legend>
        <label class="assistant-project-choice">
          <input
            type="radio"
            name="github-method"
            checked={method === "device"}
            disabled={!deviceFlow}
            onChange={() => setMethod("device")}
          />
          <span>
            <strong>GitHub App (recommended)</strong>
            <small>
              {deviceFlow
                ? "Shows a code to enter on github.com. Works on the repositories you install the app on."
                : "Not available: the publisher has no GitHub App client ID."}
            </small>
          </span>
        </label>
        <label class="assistant-project-choice">
          <input
            type="radio"
            name="github-method"
            checked={method === "bot"}
            disabled={!deviceFlow}
            onChange={() => setMethod("bot")}
          />
          <span>
            <strong>GitHub App bot</strong>
            <small>
              Pushes and opens pull requests as the app itself, not as you, so
              you can review and approve them. Needs the app's private key.
            </small>
          </span>
        </label>
        <label class="assistant-project-choice">
          <input
            type="radio"
            name="github-method"
            checked={method === "token"}
            onChange={() => setMethod("token")}
          />
          <span>
            <strong>Fine-grained token</strong>
            <small>
              For repositories the app cannot be installed on. Give it Contents
              and Pull requests (read and write) on those repositories only.
            </small>
          </span>
        </label>
      </fieldset>
      {method === "token" && (
        <label>
          <span>Token</span>
          <input
            type="password"
            value={token}
            autoComplete="off"
            spellcheck={false}
            placeholder="github_pat_…"
            onInput={(event) => setToken(event.currentTarget.value)}
          />
        </label>
      )}
      {method === "bot" && <PrivateKeyField onKey={setPrivateKey} />}
      {error && (
        <div class="assistant-project-error" role="alert">
          <p>{error}</p>
        </div>
      )}
      <footer>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button
          class="primary"
          type="submit"
          disabled={busy || (method === "bot" && !privateKey)}
        >
          {busy
            ? "Connecting…"
            : method === "device"
              ? "Get a code"
              : "Connect"}
        </button>
      </footer>
    </form>
  );
}

function RepositoryForm({
  settings,
  connections,
  onCancel,
  onSaved,
}: {
  settings: RepositorySettings | null;
  connections: GitHubConnection[];
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [repository, setRepository] = useState(settings?.repository ?? "");
  const [commands, setCommands] = useState(
    settings?.validation.join("\n") ?? "",
  );
  const [connectionId, setConnectionId] = useState(
    settings?.publish?.connectionId ?? "",
  );
  const [followUp, setFollowUp] = useState(settings?.followUp !== undefined);
  const [accounts, setAccounts] = useState(
    settings?.followUp?.accounts.join(", ") ?? "",
  );
  const [replies, setReplies] = useState(settings?.followUp?.replies === true);
  const [triage, setTriage] = useState(settings?.triage !== undefined);
  const [findings, setFindings] = useState(settings?.findings !== undefined);
  const [ideas, setIdeas] = useState(settings?.ideas !== undefined);
  const [updates, setUpdates] = useState(settings?.updates !== undefined);
  const hasBacklog = BACKLOG_REPOSITORY.test(repository.trim());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The server refuses it without both.
  const canFollowUp = connectionId !== "" && parseCommands(commands).length > 0;

  const submit = async (event: Event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await requestJson("/api/tasks/repositories", {
        method: "PUT",
        body: {
          repository: repository.trim(),
          validation: parseCommands(commands),
          connectionId: connectionId || null,
          followUpAccounts:
            followUp && canFollowUp
              ? accounts.split(/[\s,]+/u).filter(Boolean)
              : null,
          followUpReplies: followUp && canFollowUp && replies,
          ...(hasBacklog
            ? {
                triageFeedback: triage && canFollowUp,
                buildFindings: findings && canFollowUp,
                buildIdeas: ideas && canFollowUp,
                reviewUpdates: updates && canFollowUp,
              }
            : {}),
        },
      });
      onSaved();
    } catch (caught) {
      setError(errorText(caught));
      setBusy(false);
    }
  };

  return (
    <form class="assistant-project-form" onSubmit={submit}>
      <label>
        <span>Repository</span>
        <input
          value={repository}
          readOnly={settings !== null}
          placeholder="https://github.com/you/repo"
          onInput={(event) => setRepository(event.currentTarget.value)}
        />
      </label>
      <label>
        <span>
          Validation commands, one per line (run in order on each task's commit;
          all must pass)
        </span>
        <textarea
          rows={4}
          value={commands}
          spellcheck={false}
          placeholder={"npm ci\nnpm test"}
          onInput={(event) => setCommands(event.currentTarget.value)}
        />
      </label>
      <label>
        <span>Publish tasks as draft pull requests with</span>
        <select
          value={connectionId}
          onChange={(event) => setConnectionId(event.currentTarget.value)}
        >
          <option value="">Don't publish</option>
          {connections.map((connection) => (
            <option key={connection.id} value={connection.id}>
              {connection.login
                ? `@${connection.login}`
                : connection.commitName}
            </option>
          ))}
        </select>
      </label>
      <p class="assistant-project-hint">
        Publishing pushes each task's commit to its own agentlink/ branch (never
        forced) and opens or updates that task's draft pull request. It never
        merges or touches other branches.
      </p>
      <label class="assistant-project-choice">
        <input
          type="checkbox"
          checked={followUp && canFollowUp}
          disabled={!canFollowUp}
          onChange={(event) => setFollowUp(event.currentTarget.checked)}
        />
        <span>
          <strong>Fix task pull requests automatically</strong>
          <small>
            {canFollowUp
              ? "A failed check or a trusted comment continues the task. A fix that passes validation and another model's review is pushed to the same pull request without asking, up to 3 attempts before it stops and tells you. You still merge."
              : "Needs validation commands and a publishing account."}
          </small>
        </span>
      </label>
      {followUp && canFollowUp && (
        <label>
          <span>
            GitHub accounts whose comments may start a fix (leave empty for
            failed checks only)
          </span>
          <input
            value={accounts}
            autoComplete="off"
            spellcheck={false}
            placeholder="your-username"
            onInput={(event) => setAccounts(event.currentTarget.value)}
          />
        </label>
      )}
      {followUp && canFollowUp && (
        <label class="assistant-project-choice">
          <input
            type="checkbox"
            checked={replies}
            onChange={(event) => setReplies(event.currentTarget.checked)}
          />
          <span>
            <strong>Reply on the pull request</strong>
            <small>
              Comments on that pull request, as the publishing account, when a
              fix is pushed, no change was needed or it needs you. Answers an
              inline review comment in its thread.
            </small>
          </span>
        </label>
      )}
      {hasBacklog && (
        <label class="assistant-project-choice">
          <input
            type="checkbox"
            checked={triage && canFollowUp}
            disabled={!canFollowUp}
            onChange={(event) => setTriage(event.currentTarget.checked)}
          />
          <span>
            <strong>Triage and fix feedback automatically</strong>
            <small>
              {canFollowUp
                ? "Each feedback report starts a task that checks it against the code. A fix that passes validation and another model's review opens a draft pull request without asking; otherwise the reason is recorded in the backlog. One at a time, up to 5 a day, however many pull requests are open. You still merge."
                : "Needs validation commands and a publishing account."}
            </small>
          </span>
        </label>
      )}
      {hasBacklog && (
        <label class="assistant-project-choice">
          <input
            type="checkbox"
            checked={findings && canFollowUp}
            disabled={!canFollowUp}
            onChange={(event) => setFindings(event.currentTarget.checked)}
          />
          <span>
            <strong>Build code review findings automatically</strong>
            <small>
              {canFollowUp
                ? "Each bug the code review job finds, and each performance problem or missing test with high impact, starts a task that checks it against the code. Smaller findings and refactors wait to be done together with related work, and you are asked about the plan for a larger refactor first. A change that passes validation and another model's review opens a draft pull request without asking. One at a time, up to 50 a day, separately from feedback. You still merge."
                : "Needs validation commands and a publishing account."}
            </small>
          </span>
        </label>
      )}
      {hasBacklog && (
        <label class="assistant-project-choice">
          <input
            type="checkbox"
            checked={ideas && canFollowUp}
            disabled={!canFollowUp}
            onChange={(event) => setIdeas(event.currentTarget.checked)}
          />
          <span>
            <strong>Build feature ideas automatically</strong>
            <small>
              {canFollowUp
                ? "Each idea from the jobs chosen in the improvement backlog starts a task that decides whether it is worth building. If so, its smallest useful version opens a draft pull request once it passes validation and another model's review; otherwise the reason is recorded in the backlog. One at a time, up to 3 a day. You still merge."
                : "Needs validation commands and a publishing account."}
            </small>
          </span>
        </label>
      )}
      {hasBacklog && (
        <label class="assistant-project-choice">
          <input
            type="checkbox"
            checked={updates && canFollowUp}
            disabled={!canFollowUp}
            onChange={(event) => setUpdates(event.currentTarget.checked)}
          />
          <span>
            <strong>Review Dependabot pull requests</strong>
            <small>
              {canFollowUp
                ? "Each update is tried in a task, major versions included. The Assistant comments on Dependabot's pull request with what changed, what to watch out for and whether it would merge it. If the update breaks something it can fix, it opens a separate draft pull request with the update and the fix. Up to 5 a day. It never approves or merges."
                : "Needs validation commands and a publishing account."}
            </small>
          </span>
        </label>
      )}
      {error && (
        <div class="assistant-project-error" role="alert">
          <p>{error}</p>
        </div>
      )}
      <footer>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button class="primary" type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </button>
      </footer>
    </form>
  );
}
