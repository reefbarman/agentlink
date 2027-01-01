import {
  CodexSoundError,
  listCodexVoices,
  type CodexVoice,
} from "@agentlink/node-host";
import {
  errorResult,
  jsonResult,
  type ToolResult,
} from "@agentlink/protocol/tool-result";

import { resolveCodexSoundLogin } from "./codexSoundAuth.js";

const DEFAULT_MAX_RESULTS = 20;
const MAX_RESULTS = 50;

function words(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

/** Voices sharing at least one word with the query, best matches first. */
function filterVoices(voices: CodexVoice[], query: string): CodexVoice[] {
  const wanted = [...words(query)];
  if (wanted.length === 0) return voices;
  return voices
    .map((voice) => {
      const described = words(voice.description);
      return {
        voice,
        score: wanted.filter((word) => described.has(word)).length,
      };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ voice }) => voice);
}

function wholeNumber(value: unknown, fallback: number, min: number): number {
  const number = Math.floor(Number(value ?? fallback));
  return Number.isFinite(number) ? Math.max(number, min) : fallback;
}

export async function handleListVoices(
  params: Record<string, unknown>,
  context: { signal: AbortSignal | undefined },
): Promise<ToolResult> {
  const login = await resolveCodexSoundLogin();
  if (!login) {
    return errorResult(
      "list_voices needs a ChatGPT/Codex sign-in. OpenAI does not offer these voices with an API key.",
    );
  }
  let voices: CodexVoice[];
  try {
    voices = await listCodexVoices({
      auth: login.auth,
      refreshAuth: login.refreshAuth,
      signal: context.signal,
    });
  } catch (error) {
    return errorResult(
      `The voices could not be listed: ${error instanceof Error ? error.message : String(error)}`,
      error instanceof CodexSoundError
        ? login.signInHint(error.httpStatus)
        : undefined,
    );
  }

  const query = typeof params.query === "string" ? params.query : "";
  const matches = filterVoices(voices, query);
  const offset = wholeNumber(params.offset, 0, 0);
  const limit = Math.min(
    wholeNumber(params.max_results, DEFAULT_MAX_RESULTS, 1),
    MAX_RESULTS,
  );
  const page = matches.slice(offset, offset + limit);
  const next = offset + page.length;
  return jsonResult({
    total_voices: voices.length,
    matching_voices: matches.length,
    voices: page.map(({ voiceId, description }) => ({
      voice_id: voiceId,
      description,
    })),
    ...(page.length > 0 && next < matches.length ? { next_offset: next } : {}),
    ...(matches.length === 0
      ? { hint: "No description uses those words. Try others, or omit query." }
      : {}),
  });
}
