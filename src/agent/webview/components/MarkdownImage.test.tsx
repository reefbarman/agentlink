// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";

import {
  MarkdownImageProvider,
  useMarkdownImageHost,
  type MarkdownImageHost,
} from "./MarkdownImage";

afterEach(cleanup);

function renderHost(characters: number): MarkdownImageHost {
  let host: MarkdownImageHost | null = null;
  function Capture() {
    host = useMarkdownImageHost();
    return null;
  }
  const src = "x".repeat(characters);
  render(
    <MarkdownImageProvider
      scopeKey="s"
      resolve={async () => ({ status: "ready", src, mimeType: "image/png" })}
    >
      <Capture />
    </MarkdownImageProvider>,
  );
  if (!host) throw new Error("Markdown image host was not provided");
  return host;
}

describe("MarkdownImageProvider cache", () => {
  it("drops the oldest images once large originals exceed the size budget", async () => {
    const host = renderHost(50 * 1024 * 1024);
    await host.resolve("a", false);
    await host.resolve("b", false);
    expect(host.peek("a")).toBeDefined();

    await host.resolve("c", false);
    expect(host.peek("a")).toBeUndefined();
    expect(host.peek("b")).toBeDefined();
    expect(host.peek("c")).toBeDefined();

    // Evicted sizes are released, so the next image drops only one more.
    await host.resolve("d", false);
    expect(host.peek("b")).toBeUndefined();
    expect(host.peek("c")).toBeDefined();
    expect(host.peek("d")).toBeDefined();
  });

  it("keeps the newest image even when it exceeds the budget alone", async () => {
    const host = renderHost(130 * 1024 * 1024);
    await host.resolve("a", false);
    expect(host.peek("a")).toBeDefined();
  });
});
