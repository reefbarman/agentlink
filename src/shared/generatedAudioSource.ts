import { classifyMarkdownImageSource } from "./markdownImageSource";

/** Only a completed save has a playable file. Pending receipts are not clips. */
export function generatedAudioSource(block: {
  name: string;
  complete: boolean;
  result: string;
}) {
  if (block.name !== "generate_audio" || !block.complete || !block.result)
    return null;
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(block.result);
  } catch {
    return null;
  }
  if (payload?.status !== "accepted" || typeof payload.path !== "string")
    return null;

  // The Markdown destination identifies the right root in multi-root workspaces.
  const destination =
    typeof payload.show_in_chat === "string"
      ? /\]\(<(.+?)>\)/.exec(payload.show_in_chat)?.[1]
      : undefined;
  const src = destination ?? payload.path;
  const source = classifyMarkdownImageSource(src);
  if (source?.kind !== "file" || !/\.wav$/i.test(source.path)) return null;
  return { src, label: source.path.split(/[\\/]/).pop()! };
}
