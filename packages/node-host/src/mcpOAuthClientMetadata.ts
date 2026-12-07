/**
 * AgentLink's OAuth Client ID Metadata Document (CIMD) URL.
 *
 * Authorization servers that advertise `client_id_metadata_document_supported`
 * receive this URL as the `client_id` instead of a Dynamic Client Registration
 * request. The document is published from `github-pages/oauth-client.json` in
 * the AgentLink repository. Its `client_id` must equal this URL byte for byte,
 * and its `redirect_uris` must cover every loopback callback shape below.
 * Changing the URL changes AgentLink's OAuth identity for every server that
 * has admitted it, so treat it as permanent.
 */
export const AGENTLINK_OAUTH_CLIENT_METADATA_URL =
  "https://reefbarman.github.io/agentlink/oauth-client.json";

/**
 * Fixed loopback callback path for standalone hosts (Desktop, CLI). The
 * document lists it without a port; CIMD servers accept any loopback port
 * (RFC 8252 §7.3) but match the path exactly, so callbacks are routed by the
 * OAuth `state` value rather than a per-server path segment.
 */
export const NODE_HOST_MCP_OAUTH_CALLBACK_PATH = "/mcp/oauth/callback";
