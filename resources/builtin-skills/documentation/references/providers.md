# Providers and OpenAI-compatible Setup

AgentLink has first-class ChatGPT/Codex subscription sign-in and OpenAI API-key support. Other providers connect through an **OpenAI Chat Completions-compatible endpoint**, including OpenRouter, local model servers, and Claude through Meridian.

This guide covers VS Code setup and the shared connection file. AgentLink Desktop reads the same file on the same Mac. Browser Ask Agent can use configured models but cannot create or edit provider configuration. For terminal-specific setup, see [Standalone CLI](standalone-cli.md).

## Desktop and Browser Ask Agent selection restore

Desktop and Browser Ask Agent retain the saved model and thinking level while provider catalogs load or reconnect. A temporary fallback does not replace those preferences: when the saved model returns, its selection and supported thinking level are restored. If the active model does not support the saved thinking level, the current request uses a supported default without erasing the saved choice. Explicitly choosing another model or thinking level updates the corresponding preference.

## Codex thinking summaries

AgentLink requests detailed reasoning summaries for reasoning-enabled OpenAI/Codex requests, including GPT-6.3 Astra, GPT-6.2 Sol, GPT-6 Astra and GPT-6.1 Sol over a ChatGPT/Codex subscription.

ChatGPT/Codex subscription requests use the full Responses API for every model, so a model can call several tools in one reply. Codex's own catalog marks the GPT-6.x Astra and Sol models for the lighter Responses Lite format, but AgentLink's Lite path disables parallel tool calls. AgentLink uses full Responses unless a model is known to require Lite. GPT-6.2 Sol places its tool definitions and instructions at the start of the conversation, as Lite does, because the backend otherwise caches only about half of its fixed prompt. It still uses the full format and can call several tools in one reply. GPT-6.3 Astra uses the same leading-input layout for regular OAuth turns. Hosted web turns keep the normal Responses layout. Summaries appear as thinking blocks when the provider returns them, over both WebSocket and HTTP/SSE transport. These are provider-supplied summaries, not the model's full internal reasoning; a request can reason without returning a visible summary.

This is separate from OpenAI-compatible connections such as Meridian. Those connections display visible thinking text returned in streamed `reasoning` or `reasoning_content` fields; reasoning-effort configuration alone does not guarantee visible thinking text.

## Codex request identity diagnostics

Codex/OpenAI Responses requests in VS Code write `[codex] request-identity source=extension` entries to the **AgentLink Agent** Output channel. Desktop and browser Ask Agent write `source=browser-gateway-helper` entries to the helper's stderr log. Browser workspace chats use their VS Code host's entries.

Each entry contains only the transport (`http` or `websocket`) and the final outgoing `originator`, `User-Agent`, `version`, `OpenAI-Beta`, and `x-openai-internal-codex-responses-lite` header values. Missing headers are `null`; values longer than 512 characters are truncated with a `[truncated]` marker. HTTP entries observe the SDK's merged headers immediately before fetch; WebSocket entries observe connection attempts, not every message on a reused socket. They show attempted client identity, not server acceptance or dashboard attribution.

These local diagnostics do not include credentials, account/session/thread identifiers, opaque turn-routing state, request bodies, or arbitrary headers. They do not change request identity, protocol flags, or telemetry. The SDK exports opt-in `createCodexIdentityDiagnosticFetch` and `createCodexIdentityDiagnosticConnector` wrappers for hosts that need the same fixed allowlist.

## Configure an OpenAI-compatible provider

1. Open the VS Code Command Palette and run **AgentLink: Configure OpenAI-compatible Model**, or choose **Configure another provider** in an empty chat.
2. Choose **OpenRouter** or a generic compatible endpoint. Enter its API root, for example `https://openrouter.ai/api/v1` or `http://127.0.0.1:1234/v1`. Do not include `/chat/completions`: AgentLink appends it.
3. Select or create a named API-key credential. Choose no authentication only when the server permits it, such as a loopback-only local server.
4. Let AgentLink query `/models`, then select a model. If discovery is unavailable, enter the server's exact model ID manually.
5. Review the context and output limits, tool calling, thinking, image, and PDF document support. Missing catalog metadata uses editable conservative defaults, not verified capabilities. Coding-agent use requires working function/tool calls, not just text completion.
6. Save, select the model with `/model`, and send a short request. A saved credential does not establish connectivity, model entitlement, or available quota.

The wizard is **add-only**: each run creates one model backed by one connection. For existing entries or a multi-model connection, edit the shared file directly.

### Edit the provider or model list

1. **Open `~/.agentlink/openai-compatible.json`.** It's the shared VS Code and Desktop provider file, not workspace `settings.json`. The standalone CLI uses a separate file; see [Standalone CLI](standalone-cli.md).
2. **Change only the relevant entry.** To add a model to an existing provider, update that connection's `models` array. Add a new object to `connections` for a separate API root or credential. Preserve unrelated entries and stable local IDs. If removing a model, also check whether its connection's `auxiliaryModel` points to it.
3. **Check the endpoint contract.** For new models, use the exact upstream ID returned by `GET <baseUrl>/models` where available. Use the API root that serves `/chat/completions`, including any provider route prefix. Match capabilities to what that endpoint accepts. Don't copy API keys into the JSON.
4. **Save and check AgentLink's catalogue.** VS Code watches the file and applies valid changes automatically; no window reload is normally needed. Reopen `/model`, or call `list_models` with `provider: "openai-compatible:<connection-id>"` and confirm the expected entries. If AgentLink warns that it kept the previous configuration, check the `[openai-compatible]` messages in the **AgentLink Agent** Output channel for the field path, fix it, and save again. Valid JSON can still fail AgentLink's validation, and reloading won't fix an invalid field. If there is no validation warning, check whether the provider is disabled.
5. **Test the new model.** Send a short request, and test a tool round if you need agent use. A successful endpoint request doesn't prove the model appeared in AgentLink, and a picker entry doesn't prove upstream access or quota. Report those checks separately.

### Shared connection file

The file uses this envelope. If it already exists, merge entries into its `connections` array rather than replacing your other providers. This illustrative OpenRouter entry needs an accessible upstream model ID and verified limits before use:

```json
{
  "schemaVersion": 1,
  "connections": [
    {
      "id": "openrouter",
      "displayName": "OpenRouter",
      "baseUrl": "https://openrouter.ai/api/v1",
      "profile": "openrouter",
      "authKey": "openrouter-main",
      "models": [
        {
          "id": "openrouter-my-model",
          "model": "vendor/model-id",
          "displayName": "My model via OpenRouter",
          "contextWindow": 32768,
          "maxOutputTokens": 4096,
          "supportsToolUse": true,
          "supportsThinking": false,
          "supportsImages": false
        }
      ]
    }
  ]
}
```

- Connection `id` is a stable local key and creates provider ID `openai-compatible:<id>`. Use `profile: "generic"` for other Chat Completions-compatible servers.
- Model `id` is AgentLink's unique local selector ID. Model `model` is the exact upstream wire ID, which may contain a vendor prefix. Keep local IDs stable so saved sessions can resolve them.
- Optional connection-level `auxiliaryModel` must match a local `models[].id` in the **same** connection, not `models[].model`. In the example above, use `"auxiliaryModel": "openrouter-my-model"`, not `"vendor/model-id"`. Omit it unless you want to use a specific model for auxiliary requests.
- `authKey` names a credential, not its value. Run **AgentLink: Set OpenAI-compatible API Key** and select that name to store the key securely; **AgentLink: Clear OpenAI-compatible API Key** removes it. On macOS, the shared Keychain store lets local AgentLink surfaces reuse the credential. Never put API keys in this JSON or static headers.
- Omit `authKey` for a no-auth server. Do not add a dummy key merely because another client's example requires one.
- `contextWindow` and `maxOutputTokens` describe the served model's limits. VS Code agent responses default to 8,192 tokens; optional model-level `agentMaxTokens` overrides that request size and must not exceed `maxOutputTokens`.
- Declare thinking only when supported. Generic connections send no effort field by default. If the endpoint documents one, set connection-level `reasoningEffortMode` to `reasoning_effort`, `reasoning.effort`, or `output_config.effort`, and declare the model's supported `reasoningEfforts` and `defaultReasoningEffort`. These are wire contracts, not interchangeable spellings.
- Optional model-level `supportsDocuments: true` sends PDF attachments (and PDFs returned by tools) as standard Chat Completions `file` inputs. Enable it only when the endpoint accepts them. When it is off, AgentLink replaces each PDF with a short note to the model instead of failing the request. Text, Markdown, CSV and JSON documents are always sent as text. Discovery sets it from OpenRouter's `file` input modality or a Meridian-style `capabilities.pdf_input` entry.
- Optional model-level `modelFamily: "anthropic"` or `"openai"` selects vendor-appropriate prompt guidance. It does not change the endpoint, credential, or API format.
- Optional model-level `promptProfile: "compatibility"` or `"reasoning"` selects the fuller or compact instruction profile. Omit it for automatic selection. This is local AgentLink configuration, not an upstream API parameter; invalid values are rejected.

### Discover model IDs for background tasks

Ask the foreground agent to call `list_models` with a name query, for example `{ "query": "gemini argon" }`. The tool returns the configured local model ID, provider ID, declared capabilities and authentication readiness without reading the connection file into chat. In VS Code, it can be discovered through `find_native_tools` when deferred.

For a background task on that model, use the returned local `id` in `spawn_background_agent.model`, not the display name or upstream wire ID. An explicit model override takes precedence over automatic background tier routing and does not switch the foreground model. If there is no match, configure the model first using the wizard above. Catalog presence and authentication readiness do not verify upstream availability, entitlement or quota. See [model discovery](tools.md#discover-configured-models) for filters and standalone parameter differences.

### Instruction profiles

For example, add `"promptProfile": "reasoning"` to a Claude model's object to try the compact profile through Meridian. `modelFamily`, thinking support, effort, and transport do not automatically select it. Keep `"compatibility"` as a rollback if a model needs more guidance. Shorter instructions do not by themselves establish better behaviour.

Selection precedence is: VS Code's exact local model-ID override in `agentlink.modelPromptProfiles`, then the model's JSON `promptProfile`, then the maintained automatic policy, then `compatibility`. Automatic compact defaults cover Codex GPT-6.3 Astra, GPT-6.2 Sol, GPT-6 Astra, GPT-6.1 Sol, GPT-6.1 Terra, GPT-5.6 Sol/Terra, and GPT-5.5. Astra, Sol, and GPT-6.1 Terra are maintained defaults, not claims of completed behavioural evaluation. Unknown models, Claude/other compatible models without an explicit choice, Luna, and Spark stay on compatibility.

VS Code workspace, projectless and native background sessions, Browser Ask Agent, Desktop, and the CLI apply the shared selection policy to their own capability-appropriate instructions. The CLI uses its separate `cli/config.json` model objects, not the shared connection file. Browser/Desktop publications keep choices scoped to the selected model's owner even when credentials are borrowed. ACP/external agents own their own prompts. Model changes and native Codex cross-model fallback rebuild instructions before the next request; caller-authored auxiliary completion prompts remain unchanged.

Helpers advertise the profile-policy revisions they accept. Startup replaces an idle older helper that cannot accept the new catalog; an active older helper is preserved with an explicit update/restart error, not silently attached to or given stripped model preferences. Finish active browser sessions before restarting it. A newer helper can migrate authenticated previous-revision evidence; unsupported publications return reload guidance and preserve the last valid catalog.

Authenticated endpoints require HTTPS or loopback HTTP by default. Redirects are rejected. Keep local servers on loopback; do not enable `allowInsecureHttp` as a routine fix for network or authentication failures. An endpoint offering only Anthropic Messages or OpenAI Responses is not sufficient for this connection path.

See [Settings: OpenAI-compatible connections](settings.md#openai-compatible-connections) for session-ID mappings, model tiers, response limits, and quota settings.

## Use Claude Code authentication through Meridian

[Meridian](https://github.com/rynfar/meridian) is a third-party local API bridge. Its Claude backend uses Anthropic's Claude Agent SDK and your Claude sign-in, exposing an OpenAI-compatible endpoint that AgentLink can use.

**This adds Claude models to AgentLink, not the Claude Code interface or a nested Claude Code agent.** AgentLink still owns the conversation, tools, approvals, and editor integration. Claude Code authentication belongs to Meridian's backend; it is separate from an optional API key protecting the local Meridian server. Account permissions, model availability, subscription limits, and provider terms still apply. Meridian is installed and maintained separately, not bundled with AgentLink.

### 1. Install, sign in, and start the bridge

Install Node.js 22+ and the Claude Code CLI using their upstream instructions. For a new Meridian installation:

```sh
npm install -g @rynfar/meridian
claude login
MERIDIAN_PASSTHROUGH=1 MERIDIAN_DEFAULT_AGENT=passthrough meridian
```

These shell examples use POSIX syntax. On PowerShell, set the two environment variables with `$env:NAME = "value"` before running `meridian`.

**Passthrough mode is important:** Meridian returns client tool calls for AgentLink to execute through its own permissions and approval flow. Do not configure this as a server-side tool-executing agent. If Meridian already runs as a service, set these variables in that service and restart it when no requests are active, rather than starting a second process on the same port. If you maintain a linked source checkout, preserve that installation instead of replacing it with a global npm install.

Open the dashboard at `http://127.0.0.1:3456`. In another terminal, check startup and discover the model IDs offered by your running version:

```sh
curl -fsS http://127.0.0.1:3456/health
curl -fsS http://127.0.0.1:3456/v1/models
```

The default bind address is loopback. If you enable `MERIDIAN_API_KEY`, authenticated routes such as `/v1/models` need that server key. Use Meridian's authenticated setup instructions and avoid exposing it in copied logs. AgentLink does not need your Claude OAuth token.

### 2. Add the model in AgentLink

Run **AgentLink: Configure OpenAI-compatible Model** and choose a generic endpoint:

- API root: `http://127.0.0.1:3456/v1`.
- Authentication: none for the default unprotected loopback server, or a named credential containing your `MERIDIAN_API_KEY` when enabled.
- Model: choose an ID from Meridian's `/v1/models` response. Review the served context window and output limit, especially if extended context requires extra usage or account access.

After saving, edit that connection in `~/.agentlink/openai-compatible.json` to enable `meridianSessionAffinity`, and set `modelFamily: "anthropic"` on its Claude model. The following is a complete no-auth example for a server offering `claude-sonnet-4-6`; use your catalog's model and limits if they differ. Thinking, images and PDF documents are conservatively disabled here and can be enabled after verifying your server's support. PDF input through Meridian's Chat Completions endpoint needs a Meridian version that maps `file` parts to Claude documents; older versions drop them.

```json
{
  "schemaVersion": 1,
  "connections": [
    {
      "id": "meridian",
      "displayName": "Claude via Meridian",
      "baseUrl": "http://127.0.0.1:3456/v1",
      "profile": "generic",
      "meridianSessionAffinity": true,
      "quota": {
        "format": "meridian",
        "url": "http://127.0.0.1:3456/v1/usage/quota/all"
      },
      "models": [
        {
          "id": "meridian-sonnet",
          "model": "claude-sonnet-4-6",
          "displayName": "Claude Sonnet via Meridian",
          "modelFamily": "anthropic",
          "contextWindow": 200000,
          "maxOutputTokens": 8192,
          "supportsToolUse": true,
          "supportsThinking": false,
          "supportsImages": false
        }
      ]
    }
  ]
}
```

Merge this connection into an existing file, do not overwrite other entries or add a second connection with the same ID. If the wizard already created it, update that entry instead. For a protected server, add `"authKey": "meridian-local"` to the connection and store the server key with **AgentLink: Set OpenAI-compatible API Key**.

`meridianSessionAffinity` sends AgentLink's current conversation ID as `x-session-affinity`, allowing Meridian to resume its SDK session across tool-loop rounds. Do not add a fixed `x-session-affinity` or `x-session-id` header: AgentLink rejects those static headers, and a shared constant would mix conversations. Do not combine this option with a generic `sessionId` mapping.

### AgentLink companion plugin

The AgentLink source checkout includes a dependency-free Meridian plugin in
`integrations/meridian-plugin-agentlink`. It uses Meridian's existing plugin API;
the package is not yet published to npm. From that checkout, run:

```sh
node integrations/meridian-plugin-agentlink/install.mjs
curl -fsS -X POST http://127.0.0.1:3456/plugins/reload
```

Authenticate the reload if your server is protected. Enable
`meridianSessionAffinity`, confirm `agentlink-client-tools` is active in Meridian's
Plugins UI, and start a fresh conversation. Existing conversations retain
Meridian's pinned deferral policy. Docker users can mount the plugin `.js` into
Meridian's plugin directory or register its container path in `plugins.json`.

The plugin recognizes AgentLink's system-prompt identity and affinity header,
preserves the supplied tool catalog, forces client-owned execution, and disables
Meridian's automatic tool deferral for those requests. This avoids the hidden SDK
continuation that deferred tool calls can trigger. Other clients keep their
existing policy. Explicit tool deferral and operator-pinned SDK turn budgets can
still allow extra turns. High reasoning effort and large context also affect
latency. Compare the same model, effort, prompt and tools when measuring changes.

Tool renames normally need no plugin change because it uses the current catalog.
Changes to prompt identity, session headers or explicit deferral require checking
the companion plugin. To revert, disable it in Meridian, reload, and start a fresh
conversation.

The optional `quota` object enables `/usage` for the selected Meridian model in VS Code and browser workspace chats. It queries the configured endpoint only when invoked, displays each profile separately, and reuses the connection credential for this same-origin URL. Meridian's active profile label is not proof of which account served a particular chat. Browser Ask Agent does not currently offer `/usage`.

### 3. Try the connection

- [ ] Select the Claude model with `/model` and send a short message.
- [ ] In a VS Code workspace, ask it to read a small file. Confirm the tool activity appears in AgentLink.
- [ ] Continue the same conversation and check that follow-up tool rounds work.
- [ ] Run `/usage` if quota reporting is configured.

## Truncated responses and continuation

In built-in foreground workspace chats, AgentLink preserves a response that the provider reports as truncated (`max_tokens`) and makes up to two automatic continuation attempts per run. The continuation asks the model to resume the task without repeating completed work, keep output concise, and use smaller tool-call batches or edits. Tool calls from a truncated response are never executed, even when their arguments look complete; the next response must reissue any calls still needed. Cancellation, queued user messages, and explicit API-turn budgets take priority over automatic continuation. Background reviews retain their separate bounded final-result recovery.

If truncation persists, the chat shows a paused warning rather than claiming a successful retry. Send **Continue** to resume, or change models first. Retry counts require retry metadata, and a later bookkeeping row alone does not establish recovery. VS Code and browser workspace chats use the same warning renderer.

For Meridian, a truncation signal can also represent an exhausted SDK turn or an interrupted stream, not just a literal model output-token limit. Increasing `agentMaxTokens` may help a genuinely output-limited request but is not a universal fix. Verify how your Meridian version handles client limits. Trying medium reasoning effort can reduce long thinking-heavy turns; keep higher effort available for harder tasks. After changing the companion plugin or tool-deferral policy, test a fresh conversation.

## Troubleshooting

| Symptom                             | Check                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connection refused                  | Is the server running on the expected host and port? For Meridian, check `/health`. With a remote VS Code extension host, `127.0.0.1` means that remote host, not your laptop.                                                                                                                                                                                                                                                                                      |
| 404 from model requests             | Use the API root ending in `/v1`, not the dashboard root or the full `/chat/completions` URL. Check that Chat Completions is supported.                                                                                                                                                                                                                                                                                                                             |
| 401 or 403                          | Check the named credential and server authentication separately from model-account authentication. For Meridian, a valid local server key does not replace Claude sign-in.                                                                                                                                                                                                                                                                                          |
| Model missing or rejected           | Check `/v1/models` and the exact upstream wire ID. Discovery is user-invoked, not an automatic catalog refresh, and listing a model does not guarantee account entitlement.                                                                                                                                                                                                                                                                                         |
| Tool calls do not work              | Verify served tool support and `supportsToolUse`. For Meridian, verify passthrough mode. Text-only completion support is not sufficient.                                                                                                                                                                                                                                                                                                                            |
| Context or output rejected          | Match limits to the served model and account, not another model's advertised maximum. Check `agentMaxTokens` when changing VS Code response size.                                                                                                                                                                                                                                                                                                                   |
| Thinking rejected                   | Check the endpoint's actual effort field and model effort values; do not guess a mapping from the vendor name.                                                                                                                                                                                                                                                                                                                                                      |
| Malformed JSON tool arguments       | The warning gives the tool, argument size and finish reason. `length` or `missing` points to a truncated response; a valid finish reason with several calls can mean the bridge mixed up their arguments. For Meridian, update to a version that routes streamed arguments per tool block. If Meridian reports that Claude produced a tool call with invalid JSON arguments, the tool did not run and AgentLink retries the response once before showing the error. |
| Meridian quota fails but chat works | Check the optional quota URL, server version, and authentication. Quota configuration does not control model availability.                                                                                                                                                                                                                                                                                                                                          |

For Meridian installation, service management, account profiles, and current compatibility, use its [configuration guide](https://github.com/rynfar/meridian/blob/main/docs/configuration.md) and [Claude client setup guide](https://github.com/rynfar/meridian/blob/main/docs/agents.md). These upstream guides, not a pinned model list here, own Meridian-specific behavior.
