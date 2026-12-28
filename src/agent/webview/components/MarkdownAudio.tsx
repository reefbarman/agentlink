import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

import type {
  MarkdownAudioState,
  MarkdownAudioStore,
} from "./markdownAudioStore";

/**
 * One local audio file from Markdown `![label](path)`. The file is read only
 * when the user presses play, because clips can be tens of megabytes.
 */
export function MarkdownAudio({
  src,
  label,
  store,
}: {
  src: string;
  label: string;
  store: MarkdownAudioStore | undefined;
}) {
  const [state, setState] = useState<MarkdownAudioState | undefined>(() =>
    store?.peek(src),
  );
  const playerRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (state?.status !== "loading") return;
    let current = true;
    void state.done.then((next) => {
      if (current) setState(next);
    });
    return () => {
      current = false;
    };
  }, [state]);

  // A layout effect, so a remount re-attaches a playing element in the same
  // task. The browser pauses media that stays out of the document longer.
  useLayoutEffect(() => {
    if (state?.status !== "ready" || !store || !playerRef.current) return;
    const { clip } = state;
    const audio = store.claim(clip);
    audio.setAttribute("aria-label", label);
    playerRef.current.append(audio);
    if (clip.playWhenShown) {
      clip.playWhenShown = false;
      // Some mobile browsers need a second tap once loading has finished.
      void audio.play()?.catch(() => undefined);
    }
    return () => audio.remove();
  }, [state, store, label]);

  if (!store) {
    return (
      <span
        class="markdown-image markdown-image-unavailable"
        data-testid="markdown-audio-unavailable"
      >
        <i class="codicon codicon-unmute" aria-hidden="true" />
        <span class="markdown-image-label">{label}</span>
        <span>Audio cannot be played here.</span>
      </span>
    );
  }

  const loading = state?.status === "loading";
  const clip = state?.status === "ready" ? state.clip : undefined;
  return (
    <span class="markdown-audio" data-testid="markdown-audio">
      <span class="markdown-audio-header">
        {clip ? (
          <i class="codicon codicon-unmute" aria-hidden="true" />
        ) : (
          <button
            type="button"
            class="markdown-audio-play"
            aria-label={loading ? `Loading ${label}` : `Play ${label}`}
            disabled={loading}
            onClick={() => setState(store.load(src))}
          >
            <i
              class={`codicon ${loading ? "codicon-loading codicon-modifier-spin" : "codicon-play"}`}
              aria-hidden="true"
            />
          </button>
        )}
        <span class="markdown-image-label" title={src}>
          {label}
        </span>
        {clip && (
          <a
            class="icon-button markdown-audio-download"
            href={clip.url}
            download={clip.name ?? "audio"}
            title="Download audio"
            aria-label={`Download ${label}`}
          >
            <i class="codicon codicon-save" aria-hidden="true" />
          </a>
        )}
      </span>
      {clip && <span ref={playerRef} />}
      {state?.status === "failed" && (
        <span class="markdown-audio-error" role="alert">
          {state.message}
        </span>
      )}
    </span>
  );
}
