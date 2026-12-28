import type { MarkdownImageResolution } from "../../../shared/markdownImageSource";

/** Loaded clips kept per chat. Clips still on screen are never dropped. */
const MAX_LOADED_CLIPS = 6;

export interface LoadedAudioClip {
  url: string;
  name?: string;
  /** Set by the click that loaded the clip; cleared once playback starts. */
  playWhenShown: boolean;
  elements: HTMLAudioElement[];
}

export type MarkdownAudioState =
  | { status: "loading"; done: Promise<MarkdownAudioState> }
  | { status: "ready"; clip: LoadedAudioClip }
  | { status: "failed"; message: string };

export interface MarkdownAudioStore {
  peek: (src: string) => MarkdownAudioState | undefined;
  /** Loads the clip on first use. A failed clip is tried again. */
  load: (src: string) => MarkdownAudioState;
  /**
   * An audio element for the clip that is not on screen elsewhere. Reusing it
   * keeps playback going when streaming text replaces the surrounding DOM.
   */
  claim: (clip: LoadedAudioClip) => HTMLAudioElement;
  dispose: () => void;
}

function audioBlob(dataUrl: string, mimeType: string): Blob {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: mimeType });
}

export function createMarkdownAudioStore(
  resolve: (src: string) => Promise<MarkdownImageResolution>,
): MarkdownAudioStore {
  const states = new Map<string, MarkdownAudioState>();
  let disposed = false;

  const evict = (newest: string) => {
    let excess =
      [...states.values()].filter((state) => state.status === "ready").length -
      MAX_LOADED_CLIPS;
    for (const [src, state] of states) {
      if (excess <= 0) return;
      if (
        src === newest ||
        state.status !== "ready" ||
        state.clip.elements.some((element) => element.isConnected)
      ) {
        continue;
      }
      URL.revokeObjectURL(state.clip.url);
      states.delete(src);
      excess -= 1;
    }
  };

  const fetchClip = async (src: string): Promise<MarkdownAudioState> => {
    try {
      const result = await resolve(src);
      if (result.status !== "ready" || !result.mimeType.startsWith("audio/")) {
        return {
          status: "failed",
          message:
            result.status === "unavailable"
              ? result.message
              : "This is not a supported audio file.",
        };
      }
      if (disposed) return { status: "failed", message: "Chat closed." };
      return {
        status: "ready",
        clip: {
          url: URL.createObjectURL(audioBlob(result.src, result.mimeType)),
          name: result.name,
          playWhenShown: true,
          elements: [],
        },
      };
    } catch (error) {
      return {
        status: "failed",
        message: error instanceof Error ? error.message : "Audio unavailable.",
      };
    }
  };

  return {
    peek: (src) => states.get(src),
    load: (src) => {
      const known = states.get(src);
      if (known && known.status !== "failed") return known;
      const loading: MarkdownAudioState = {
        status: "loading",
        done: fetchClip(src).then((next) => {
          if (!disposed) {
            states.set(src, next);
            evict(src);
          }
          return next;
        }),
      };
      states.set(src, loading);
      return loading;
    },
    claim: (clip) => {
      const free = clip.elements.find((element) => !element.isConnected);
      if (free) return free;
      const element = document.createElement("audio");
      element.controls = true;
      element.preload = "metadata";
      element.className = "markdown-audio-player";
      element.src = clip.url;
      clip.elements.push(element);
      return element;
    },
    dispose: () => {
      disposed = true;
      for (const state of states.values()) {
        if (state.status !== "ready") continue;
        for (const element of state.clip.elements) element.pause();
        URL.revokeObjectURL(state.clip.url);
      }
      states.clear();
    },
  };
}
