import {
  hasCodexSoundPermission,
  type CodexSoundAuth,
} from "@agentlink/node-host";

import { openAiCodexAuthManager } from "../agent/providers/codex/OpenAiCodexAuthManager.js";

const SIGN_IN_HINT =
  "This ChatGPT login may not include the permission sound generation needs. Ask the user to run the command 'AgentLink: Re-sign In / Replace ChatGPT/Codex Account', then try again.";

export interface CodexSoundLogin {
  auth: CodexSoundAuth;
  /** Name of the ChatGPT account, for the user. */
  account: string;
  refreshAuth: () => Promise<CodexSoundAuth | null>;
  /** Advice to sign in again when the login looks like the problem. */
  signInHint: (httpStatus?: number) => { hint?: string };
}

/** The active ChatGPT login, or undefined when there is only an API key. */
export async function resolveCodexSoundLogin(): Promise<
  CodexSoundLogin | undefined
> {
  const auth = await openAiCodexAuthManager.resolveModelAuth();
  if (auth?.method !== "oauth") return undefined;
  return {
    auth: { bearerToken: auth.bearerToken, accountId: auth.accountId },
    account:
      auth.oauthAccountLabel ?? auth.oauthAccountEmail ?? "active account",
    refreshAuth: async () => {
      const refreshed = await openAiCodexAuthManager.forceRefreshModelAuth(
        "oauth",
        { oauthAccountPoolId: auth.oauthAccountPoolId },
      );
      return refreshed?.method === "oauth"
        ? {
            bearerToken: refreshed.bearerToken,
            accountId: refreshed.accountId,
          }
        : null;
    },
    signInHint: (httpStatus) =>
      httpStatus === 401 ||
      httpStatus === 403 ||
      hasCodexSoundPermission(auth.bearerToken) === false
        ? { hint: SIGN_IN_HINT }
        : {},
  };
}
