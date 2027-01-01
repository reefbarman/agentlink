import { describe, expect, it, vi } from "vitest";
import {
  executeCodexImageSearch,
  executeCodexStandaloneWeb,
  parseCodexImageSearchOutput,
  prepareCodexStandaloneWebRequest,
  selectCodexWebConversation,
} from "./standaloneWeb.js";
import imageQueryResponse from "./fixtures/imageQueryResponse.json";

import { normalizeCoreWebAccessSettings } from "@agentlink/core/web-access";

// Tests must not depend on the timezone of the machine running them.
const detectedLocation = vi.hoisted(() => ({
  value: undefined as { country?: string; timezone?: string } | undefined,
}));
vi.mock("./systemLocation.js", () => ({
  detectSystemApproximateLocation: () => detectedLocation.value,
}));

const auth = {
  method: "oauth" as const,
  bearerToken: "test-token",
  accountId: "account-1",
  canRefresh: true,
};

describe("parseCodexImageSearchOutput", () => {
  it("parses every image in a captured provider response", () => {
    const records = parseCodexImageSearchOutput(imageQueryResponse.output);

    expect(records.map((record) => record.refId)).toEqual([
      "turn0image0",
      "turn0image1",
      "turn0image8",
      "turn0image9",
      "turn0image10",
    ]);
    // A page with no title still parses.
    expect(records[0]).toMatchObject({
      imageUrl:
        "https://upload.wikimedia.org/wikipedia/commons/b/b9/Southern_Cassowary_JCB.jpg",
      title: "Southern Cassowary in Queensland",
      sourceUrl: "https://en.wikipedia.org/wiki/List_of_birds_of_Australia",
      caption: expect.stringMatching(/^A southern cassowary/),
    });
    expect(records[0]).not.toHaveProperty("sourceTitle");
    expect(records[1]).toMatchObject({
      sourceTitle:
        "11 Birds Like Ostriches (With Pictures) - Wildlife Informer",
      sourceUrl: "https://wildlifeinformer.com/birds-like-ostriches/",
    });
    // Multi-line page titles and image URLs with query strings.
    expect(records[2]).toMatchObject({
      sourceTitle: expect.stringMatching(
        /^Southern Cassowary from South Mission beach.*…$/,
      ),
      sourceUrl: "https://www.inaturalist.org/observations/738742",
    });
    expect(records[3]?.imageUrl).toMatch(/\?crop=focalpoint&.*&w=1200$/);
  });

  it("skips blocks that do not match the format exactly", () => {
    const separator = "-".repeat(80);
    const block = (source: string, id: string, image: string) =>
      `Page (${source})\ncite${id} \nImage URL: ${image}# Title\n\nCaption`;
    const page = "https://example.com/page";
    const image = "https://example.com/a.jpg";

    expect(
      parseCodexImageSearchOutput(
        [
          block(page, "turn0search1", image),
          block("javascript:alert(1)", "turn0image1", image),
          block(page, "turn0image2", "data:image/png;base64,AAAA"),
          block(page, "turn0image3", "https://user:secret@example.com/a.jpg"),
          "Image URL: https://example.com/no-source.jpg# Title",
          block(page, "turn0image4", image),
          block(page, "turn0image5", image),
        ].join(separator),
      ).map((record) => record.refId),
    ).toEqual(["turn0image4"]);
  });
});

describe("executeCodexImageSearch", () => {
  const respond = (payload: unknown) =>
    vi.fn<typeof globalThis.fetch>(
      async () => new Response(JSON.stringify(payload), { status: 200 }),
    );
  const search = (
    fetch: typeof globalThis.fetch,
    settings: Parameters<typeof normalizeCoreWebAccessSettings>[0] = {},
    input: Record<string, unknown> = { query: "southern cassowary" },
  ) =>
    executeCodexImageSearch({
      auth,
      sessionId: "session-images",
      model: "gpt-test",
      input,
      settings: normalizeCoreWebAccessSettings(settings),
      fetch,
    });

  it("sends image_query and caps the results itself", async () => {
    const fetch = respond(imageQueryResponse);
    const result = await search(
      fetch,
      {},
      { query: "southern cassowary", max_results: 2 },
    );

    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
      id: "session-images:web",
      model: "gpt-test",
      commands: { image_query: [{ q: "southern cassowary" }] },
      settings: { image_settings: { max_results: 2 } },
    });
    expect(result.status).toBe("ok");
    expect(result.images).toHaveLength(2);
    expect(result.images[0]).toMatchObject({
      image_url:
        "https://upload.wikimedia.org/wikipedia/commons/b/b9/Southern_Cassowary_JCB.jpg",
      source_url: "https://en.wikipedia.org/wiki/List_of_birds_of_Australia",
    });
    expect(result).not.toHaveProperty("blocked_by_domain_policy");
  });

  it.each([
    ["image", "upload.wikimedia.org"],
    ["source page", "en.wikipedia.org"],
  ])("drops images whose %s domain is blocked", async (_kind, domain) => {
    const result = await search(respond(imageQueryResponse), {
      blockedDomains: [domain],
    });
    expect(result.images).toHaveLength(4);
    expect(result.blocked_by_domain_policy).toBe(1);
    expect(JSON.stringify(result.images)).not.toContain(domain);
  });

  it("requires both the image and its page to be on allowed domains", async () => {
    // images.birdfact.com is a subdomain; iNaturalist serves from S3.
    const result = await search(respond(imageQueryResponse), {
      allowedDomains: ["birdfact.com", "inaturalist.org"],
    });
    expect(result.images.map((image) => image.source_url)).toEqual([
      "https://birdfact.com/articles/are-cassowaries-dangerous",
    ]);
    expect(result.blocked_by_domain_policy).toBe(4);
  });

  it("separates an empty answer from an unrecognized format", async () => {
    await expect(
      search(respond({ output: "", results: [] })),
    ).resolves.toMatchObject({ status: "no_results", images: [] });
    await expect(
      search(respond({ output: "A new layout", results: [] })),
    ).rejects.toThrow(/no recognizable image results/);
  });

  it("requires ChatGPT/Codex OAuth", async () => {
    const fetch = respond(imageQueryResponse);
    await expect(
      executeCodexImageSearch({
        auth: { method: "apiKey", bearerToken: "key", canRefresh: false },
        sessionId: "session-images",
        model: "gpt-test",
        input: { query: "cassowary" },
        settings: normalizeCoreWebAccessSettings(),
        fetch,
      }),
    ).rejects.toThrow(/OAuth/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("prepareCodexStandaloneWebRequest", () => {
  it("maps search preferences, recency, restrictions, and indexed mode", () => {
    const prepared = prepareCodexStandaloneWebRequest({
      sessionId: "session-1",
      model: "gpt-test",
      operation: "search",
      input: {
        query: "latest platform docs",
        max_results: 3,
        language: "en",
        time_range: "week",
        safe_search: "strict",
      },
      settings: normalizeCoreWebAccessSettings({
        nativeSearchMode: "indexed",
        allowedDomains: ["example.com"],
      }),
    });

    expect(prepared.maxResults).toBe(3);
    expect(prepared.body).toMatchObject({
      model: "gpt-test",
      commands: {
        search_query: [
          {
            q: "latest platform docs",
            recency: 7,
            domains: ["example.com"],
          },
        ],
        response_length: "short",
      },
      settings: {
        allowed_callers: ["direct"],
        external_web_access: "indexed",
        filters: { allowed_domains: ["example.com"] },
      },
    });
    const inputText = JSON.stringify(prepared.body.input);
    expect(inputText).toContain('\\"language\\":\\"en\\"');
    expect(inputText).toContain('\\"safe_search\\":\\"strict\\"');
  });

  it.each([0, 400])(
    "honours explicit start_line=%s when find is also supplied",
    (startLine) => {
      const prepared = prepareCodexStandaloneWebRequest({
        sessionId: "session-focus",
        model: "gpt-test",
        operation: "fetch",
        input: {
          url: "https://example.com/docs",
          find: "Identity headers",
          start_line: startLine,
        },
        settings: normalizeCoreWebAccessSettings(),
      });
      expect(prepared.body.commands).toEqual({
        open: [{ ref_id: "https://example.com/docs", lineno: startLine }],
        response_length: "long",
      });
      expect(JSON.stringify(prepared.body.input)).toContain("Identity headers");
    },
  );

  it("maps fetch find and enforces domain policy before transport", () => {
    const settings = normalizeCoreWebAccessSettings({
      nativeSearchMode: "live",
      blockedDomains: ["blocked.example.com"],
    });
    const prepared = prepareCodexStandaloneWebRequest({
      sessionId: "session-1",
      model: "gpt-test",
      operation: "fetch",
      input: {
        url: "https://docs.example.com/page",
        find: "Authentication",
      },
      settings,
    });

    expect(prepared.body).toMatchObject({
      commands: {
        find: [
          {
            ref_id: "https://docs.example.com/page",
            pattern: "Authentication",
          },
        ],
        response_length: "long",
      },
      settings: {
        external_web_access: true,
        filters: { blocked_domains: ["blocked.example.com"] },
      },
    });

    expect(() =>
      prepareCodexStandaloneWebRequest({
        sessionId: "session-1",
        model: "gpt-test",
        operation: "fetch",
        input: { url: "https://blocked.example.com/secret" },
        settings,
      }),
    ).toThrow("blocked by web access policy");
  });

  it("sizes the fetch window from the retention budget, not the inline preview", () => {
    // Observed: the provider ignores open.lineno and serves from L0 sized by
    // max_output_tokens, so a 3000-char preview requested only 4096 tokens and
    // every continuation repeated the same page (L0-L321 of 390).
    const settings = normalizeCoreWebAccessSettings({
      maxFetchContentTokens: 12_000,
    });
    const prepared = prepareCodexStandaloneWebRequest({
      sessionId: "session-1",
      model: "gpt-test",
      operation: "fetch",
      input: { url: "https://example.com/long", max_length: 3000 },
      settings,
    });
    expect(prepared.maxContentCharacters).toBe(3000);
    expect(prepared.body.max_output_tokens).toBe(12_000);

    const capped = prepareCodexStandaloneWebRequest({
      sessionId: "session-1",
      model: "gpt-test",
      operation: "fetch",
      input: { url: "https://example.com/long", max_length: 3000 },
      settings: normalizeCoreWebAccessSettings(),
    });
    expect(capped.body.max_output_tokens).toBe(16_384);
  });
});

describe("executeCodexStandaloneWeb", () => {
  it("returns a bounded structured search result and omits encrypted output", async () => {
    let capturedInit: RequestInit | undefined;
    const webFetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        capturedInit = init;
        return new Response(
          JSON.stringify({
            encrypted_output: "must-not-leak",
            output: "opaque generated output",
            results: [
              {
                type: "text_result",
                ref_id: "turn0search0",
                url: "https://one.example.com",
                title: "One",
                snippet: "First result",
              },
              {
                type: "text_result",
                ref_id: "turn0search1",
                url: "https://two.example.com",
                title: "Two",
                snippet: "Second result",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    );

    const result = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-1",
      model: "gpt-test",
      operation: "search",
      input: { query: "example", max_results: 1 },
      settings: normalizeCoreWebAccessSettings(),
      fetch: webFetch as typeof globalThis.fetch,
    });

    expect(result.content).toContain("1. One");
    expect(result.content).not.toContain("Two");
    expect(JSON.stringify(result)).not.toContain("must-not-leak");
    // Each snippet reaches the model once: in content, not in citations or
    // a per-activity citation copy.
    expect(result.citations).toEqual([
      { url: "https://one.example.com", title: "One" },
    ]);
    expect(result.activities[0]).not.toHaveProperty("citations");
    expect(JSON.stringify(result).split("First result")).toHaveLength(2);
    expect(webFetch).toHaveBeenCalledOnce();
    expect(capturedInit?.headers).toMatchObject({
      Authorization: "Bearer test-token",
      "ChatGPT-Account-Id": "account-1",
    });
  });

  it.each([
    "Internal Error ()",
    "\n L0: Internal Error ()\n",
    "Total lines: 1\nL0: Internal Error ()",
    '【turn0view0】 Source: open({"ref_id":"https://example.com"}); Total lines: 1\nL0: Internal Error ()',
    'Internal Error ()\n【turn0view0】 Source: open({"ref_id":"https://example.com"}); Total lines: 1',
    'Internal Error ()\nciteturn0view0 [wordlim: 200] Source: open({"ref_id":"https://example.com/a.yaml","lineno":null}); Total lines: 1\nL0: Failed to fetch https://example.com/a.yaml: Cache miss',
    'Internal Error ()\n\ue200cite\ue202turn0view0\ue201 [wordlim: 200] Source: open({"ref_id":"https://example.com/a.yaml","lineno":null}); Total lines: 1\nL0: Failed to fetch https://example.com/a.yaml: Cache miss',
    'Internal Error ()\nciteturn0view0 [wordlim: 200] Source: open({"ref_id":"https://host.invalid/page","lineno":null}); Total lines: 1\nL0: URL https://host.invalid/page is not accessible via this tool.',
  ])(
    "rejects provider page-access errors instead of completing with error text: %s",
    async (output) => {
      const retainOutput = vi.fn(() => "/tmp/not-content.txt");
      await expect(
        executeCodexStandaloneWeb({
          auth,
          sessionId: "session-1",
          model: "gpt-test",
          operation: "fetch",
          input: { url: "https://example.com", find: "previous_response_id" },
          settings: normalizeCoreWebAccessSettings(),
          fetch: (async () =>
            new Response(JSON.stringify({ output }), {
              status: 200,
            })) as typeof globalThis.fetch,
          retainOutput,
        }),
      ).rejects.toThrow("provider_page_internal_error");
      expect(retainOutput).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "Internal Error ()\nL0: Failed to fetch https://raw.githubusercontent.com/o/r/main/a.c: Cache miss",
      "provider_page_internal_error: cache_miss",
      "unlikely to help",
    ],
    [
      "Internal Error ()\nL0: URL https://host.invalid/page is not accessible via this tool.",
      "provider_page_internal_error: not_accessible",
      "unlikely to help",
    ],
    [
      "Internal Error ()",
      "(provider_page_internal_error)",
      "One retry may help",
    ],
  ])(
    "reports a bounded provider failure category: %s",
    async (output, reason, guidance) => {
      const error: Error = await executeCodexStandaloneWeb({
        auth,
        sessionId: "session-1",
        model: "gpt-test",
        operation: "fetch",
        input: { url: "https://example.com" },
        settings: normalizeCoreWebAccessSettings(),
        fetch: (async () =>
          new Response(JSON.stringify({ output }), {
            status: 200,
          })) as typeof globalThis.fetch,
      }).then(
        () => new Error("expected rejection"),
        (reason: unknown) => reason as Error,
      );
      expect(error.message).toContain(reason);
      expect(error.message).toContain(guidance);
      expect(error.message).toContain("ask the coordinator");
      expect(error.message).not.toContain("raw.githubusercontent.com");
    },
  );

  it.each([
    ["https://api.modrinth.com/v2/project/sodium/version?loaders=fabric", true],
    ["https://example.com/search?q=docs", true],
    ["https://example.com/api/items", true],
    ["https://example.com/docs/page", false],
  ])(
    "explains the crawl cache for not_accessible query or API URLs: %s",
    async (url, expectHint) => {
      const error: Error = await executeCodexStandaloneWeb({
        auth,
        sessionId: "session-1",
        model: "gpt-test",
        operation: "fetch",
        input: { url },
        settings: normalizeCoreWebAccessSettings(),
        fetch: (async () =>
          new Response(
            JSON.stringify({
              output: `Internal Error ()\nL0: URL ${url} is not accessible via this tool.`,
            }),
            { status: 200 },
          )) as typeof globalThis.fetch,
      }).then(
        () => new Error("expected rejection"),
        (reason: unknown) => reason as Error,
      );
      expect(error.message).toContain("not_accessible");
      if (expectHint) {
        expect(error.message).toContain("previously crawled copies");
        expect(error.message).toContain("MCP page reader instead");
      } else {
        expect(error.message).not.toContain("previously crawled");
      }
      expect(error.message).not.toContain(url);
    },
  );

  it("retains partial content when a continuation page fails internally", async () => {
    const outputs = ["Total lines: 4\nL0: zero\nL1: one", "Internal Error ()"];
    const retainOutput = vi.fn(() => "/tmp/not-complete.txt");
    const result = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-1",
      model: "gpt-test",
      operation: "fetch",
      input: { url: "https://example.com" },
      settings: normalizeCoreWebAccessSettings(),
      fetch: (async () =>
        new Response(JSON.stringify({ output: outputs.shift() }), {
          status: 200,
        })) as typeof globalThis.fetch,
      retainOutput,
    });
    expect(result.content_truncated).toBe(true);
    expect(result.output_warning).toContain("did not advance");
    expect(result.next_start_line).toBeUndefined();
    expect(result.content).toContain("L0: zero");
    expect(result.content).not.toContain("Internal Error");
    expect(retainOutput).toHaveBeenCalledWith(
      "Total lines: 4\nL0: zero\nL1: one",
    );
  });

  it("does not mistake an article discussing internal errors for a failed read", async () => {
    const output =
      "Troubleshooting\nThe provider may return Internal Error () when it is unavailable.";
    const result = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-1",
      model: "gpt-test",
      operation: "fetch",
      input: { url: "https://example.com" },
      settings: normalizeCoreWebAccessSettings(),
      fetch: (async () =>
        new Response(JSON.stringify({ output }), {
          status: 200,
        })) as typeof globalThis.fetch,
    });
    expect(result.content).toBe(output);
    expect(result.content_origin).toBe("provider_page");
    expect(result.content_notice).toContain("not a verified byte-for-byte");
    expect(result.activities[0]?.status).toBe("completed");
  });

  it.each([
    "Total lines: 1\nL0: Failed to fetch https://example.com/a.yaml: Cache miss",
    "Total lines: 3\nL0: Internal Error ()\nL1: Failed to fetch https://example.com/a.yaml: Cache miss\nL2: This page explains how to recover from these errors.",
  ])(
    "does not reject pages without only provider error lines: %s",
    async (output) => {
      const result = await executeCodexStandaloneWeb({
        auth,
        sessionId: "session-1",
        model: "gpt-test",
        operation: "fetch",
        input: { url: "https://example.com" },
        settings: normalizeCoreWebAccessSettings(),
        fetch: (async () =>
          new Response(JSON.stringify({ output }), {
            status: 200,
          })) as typeof globalThis.fetch,
      });
      expect(result.activities[0]?.status).toBe("completed");
    },
  );

  it("retains fetched content beyond the visible preview", async () => {
    const retainOutput = vi.fn(() => "/tmp/agentlink-output-test/output.txt");
    const result = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-1",
      model: "gpt-test",
      operation: "fetch",
      input: { url: "https://example.com", max_length: 5 },
      settings: normalizeCoreWebAccessSettings(),
      fetch: (async () =>
        new Response(JSON.stringify({ output: "abcdefghij", results: [] }), {
          status: 200,
        })) as typeof globalThis.fetch,
      retainOutput,
    });

    expect(result).toMatchObject({
      content: "abcde\n\n[Content truncated by AgentLink]",
      content_truncated: true,
      output_file: "/tmp/agentlink-output-test/output.txt",
      output_warning: expect.stringContaining("read_file"),
    });
    expect(retainOutput).toHaveBeenCalledWith("abcdefghij");
  });

  it("continues a navigation-only find response with open and previews the source match", async () => {
    const outputs = [
      'Source: find({"pattern":"Identity headers"}); Total lines: 10\nL0: navigation\nL1: more navigation',
      "Total lines: 10\nL2: ## IDENTITY HEADERS\nL3: Tailscale-User-Login",
    ];
    const requestBodies: Array<{ commands: unknown }> = [];
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        requestBodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ output: outputs.shift() }), {
          status: 200,
        });
      },
    );
    const retainOutput = vi.fn(() => "/tmp/focused-output.txt");
    const result = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-focus",
      model: "gpt-test",
      operation: "fetch",
      input: { url: "https://example.com/docs", find: "Identity headers" },
      settings: normalizeCoreWebAccessSettings(),
      fetch,
      retainOutput,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(requestBodies[0]?.commands).toMatchObject({
      find: [{ pattern: "Identity headers" }],
    });
    expect(requestBodies[1]?.commands).toEqual({
      open: [{ ref_id: "https://example.com/docs", lineno: 2 }],
      response_length: "long",
    });
    expect(result.content).toMatch(/^L2: ## IDENTITY HEADERS/);
    expect(result.content).toContain("Tailscale-User-Login");
    expect(result.content).not.toContain("navigation");
    expect(result.next_start_line).toBe(4);
    expect(retainOutput).toHaveBeenCalledWith(
      expect.stringContaining("L0: navigation"),
    );
    expect(retainOutput).toHaveBeenCalledWith(
      expect.stringContaining("L2: ## IDENTITY HEADERS"),
    );
  });

  it("keeps a match near the end of a long collapsed source line inside the preview", async () => {
    const output = `Total lines: 1\nL0: ${"navigation ".repeat(1000)}Identity headers: useful content`;
    const result = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-focus",
      model: "gpt-test",
      operation: "fetch",
      input: {
        url: "https://example.com/docs",
        find: "Identity headers",
        max_length: 200,
      },
      settings: normalizeCoreWebAccessSettings(),
      fetch: (async () =>
        new Response(JSON.stringify({ output }), {
          status: 200,
        })) as typeof globalThis.fetch,
      retainOutput: () => "/tmp/retained.txt",
    });
    expect(result.content).toContain("Identity headers: useful content");
    expect(result.content.length).toBeLessThan(250);
  });

  it("previews a find match instead of the page prefix without output retention", async () => {
    const result = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-focus",
      model: "gpt-test",
      operation: "fetch",
      input: {
        url: "https://example.com/docs",
        find: "Authentication",
        start_line: 400,
      },
      settings: normalizeCoreWebAccessSettings(),
      fetch: (async () =>
        new Response(
          JSON.stringify({
            output:
              "Total lines: 402\nL399: navigation\nL400: Authentication\nL401: use a token",
          }),
          { status: 200 },
        )) as typeof globalThis.fetch,
    });
    expect(result.content).toMatch(/^L400: Authentication/);
    expect(result.content).not.toContain("navigation");
    expect(result.next_start_line).toBeUndefined();
  });

  it.each(["saved", "unavailable", "disabled"] as const)(
    "focuses explicit line previews before truncation with %s retention",
    async (retention) => {
      const initial = `Total lines: 233\nL0: ${"navigation ".repeat(100)}\nL229: earlier content L999: embedded marker\nL230: requested content\nwrapped target\nL231: next line`;
      const fetch = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              output:
                fetch.mock.calls.length === 1
                  ? initial
                  : "Total lines: 233\nL232: final line",
            }),
            { status: 200 },
          ),
      );
      const retainOutput =
        retention === "disabled"
          ? undefined
          : vi.fn(() =>
              retention === "saved" ? "/tmp/focused-output.txt" : null,
            );
      const result = await executeCodexStandaloneWeb({
        auth,
        sessionId: "session-focus",
        model: "gpt-test",
        operation: "fetch",
        input: {
          url: "https://example.com/docs",
          start_line: 230,
          max_length: 48,
        },
        settings: normalizeCoreWebAccessSettings(),
        fetch,
        retainOutput,
      });

      expect(result.content).toMatch(
        /^L230: requested content\nwrapped target/,
      );
      expect(result.content).not.toContain("navigation");
      expect(result.content).not.toContain("embedded marker");
      expect(result.content_truncated).toBe(true);
      expect(result.output_warning).not.toContain("did not advance");
      if (retention === "disabled") {
        expect(fetch).toHaveBeenCalledTimes(1);
      } else {
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(retainOutput).toHaveBeenCalledWith(
          `${initial}\n\nTotal lines: 233\nL232: final line`,
        );
      }
      if (retention === "saved") {
        expect(result.output_file).toBe("/tmp/focused-output.txt");
        expect(result.next_start_line).toBeUndefined();
      } else {
        expect(result.output_file).toBeUndefined();
        expect(result.next_start_line).toBe(232);
      }
    },
  );

  it.each([0, 230])(
    "does not label an omitted prefix as truncation for start_line %s",
    async (startLine) => {
      const focused = `L${startLine}: requested content\nwrapped target\nL${startLine + 1}: final line`;
      const output = `Provider header ${"metadata ".repeat(100)}\nTotal lines: ${startLine + 2}\n${startLine > 0 ? `L0: ${"navigation ".repeat(100)}\n` : ""}${focused}`;
      const retainOutput = vi.fn(() => "/tmp/not-needed.txt");
      const result = await executeCodexStandaloneWeb({
        auth,
        sessionId: "session-focus",
        model: "gpt-test",
        operation: "fetch",
        input: {
          url: "https://example.com/docs",
          start_line: startLine,
          max_length: 128,
        },
        settings: normalizeCoreWebAccessSettings(),
        fetch: (async () =>
          new Response(JSON.stringify({ output }), {
            status: 200,
          })) as typeof globalThis.fetch,
        retainOutput,
      });

      expect(result.content).toBe(focused);
      expect(result.content_truncated).toBeUndefined();
      expect(result.output_warning).toBeUndefined();
      expect(result.output_file).toBeUndefined();
      expect(result.next_start_line).toBeUndefined();
      expect(retainOutput).not.toHaveBeenCalled();
    },
  );

  it("keeps a focused preview and unique overlapping blocks when a later page stalls", async () => {
    const initial =
      "Total lines: 234\nL0: navigation\nL230: requested content\nL231: next line";
    const overlap =
      "Total lines: 234\nL229: earlier content\nL230: requested content\nL231: next line\nL232: new content\nwrapped addition";
    const outputs = [initial, overlap, overlap];
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ output: outputs.shift() }), {
          status: 200,
        }),
    );
    const retainOutput = vi.fn(() => "/tmp/focused-output.txt");
    const result = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-focus",
      model: "gpt-test",
      operation: "fetch",
      input: {
        url: "https://example.com/docs",
        start_line: 230,
        max_length: 200,
      },
      settings: normalizeCoreWebAccessSettings(),
      fetch,
      retainOutput,
    });

    expect(fetch).toHaveBeenCalledTimes(3);
    expect(result.content).toMatch(/^L230: requested content/);
    expect(result.content).not.toContain("navigation");
    expect(result.content_truncated).toBe(true);
    expect(result.output_warning).toContain("did not advance");
    expect(result.next_start_line).toBeUndefined();
    expect(retainOutput).toHaveBeenCalledWith(
      `${initial}\n\nL232: new content\nwrapped addition`,
    );
  });

  it("continues line-addressed pages before retaining provider output", async () => {
    const requestBodies: Record<string, unknown>[] = [];
    const retainOutput = vi.fn(() => "/tmp/agentlink-output-test/output.txt");
    const outputs = [
      "Total lines: 4\nL0: zero\nL1: one",
      "Total lines: 4\nL2: two\nL3: three",
    ];
    const result = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-1",
      model: "gpt-test",
      operation: "fetch",
      input: { url: "https://example.com", max_length: 5 },
      settings: normalizeCoreWebAccessSettings(),
      fetch: (async (_input, init) => {
        requestBodies.push(
          JSON.parse(String(init?.body)) as Record<string, unknown>,
        );
        return new Response(
          JSON.stringify({
            output: outputs[requestBodies.length - 1],
            results: [],
          }),
          { status: 200 },
        );
      }) as typeof globalThis.fetch,
      retainOutput,
    });

    expect(requestBodies).toHaveLength(2);
    expect(requestBodies[1]).toMatchObject({
      commands: { open: [{ ref_id: "https://example.com/", lineno: 2 }] },
    });
    expect(retainOutput).toHaveBeenCalledWith(`${outputs[0]}\n\n${outputs[1]}`);
    expect(result.next_start_line).toBeUndefined();
  });

  it.each([true, false])(
    "stops repeated pages without appending them or inventing progress (retention: %s)",
    async (retain) => {
      const output = "Total lines: 100\nL0: zero\nL1: one";
      const fetch = vi.fn(
        async () => new Response(JSON.stringify({ output }), { status: 200 }),
      );
      const retainOutput = vi.fn(() => (retain ? "/tmp/retained.txt" : null));
      const result = await executeCodexStandaloneWeb({
        auth,
        sessionId: "session-1",
        model: "gpt-test",
        operation: "fetch",
        input: { url: "https://example.com/", max_length: 1000 },
        settings: normalizeCoreWebAccessSettings(),
        fetch: fetch as typeof globalThis.fetch,
        retainOutput,
      });
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(retainOutput).toHaveBeenCalledWith(output);
      expect(result.next_start_line).toBeUndefined();
      expect(result.output_warning).toContain("did not advance");
      expect(result.content_truncated).toBe(true);
    },
  );

  it("names the unserved line range when the provider stops short of the reported total", async () => {
    // Observed: a 595-line raw source file stopped at L405 and the provider
    // could not serve a continuation, with no hint that content was missing.
    const outputs = [
      "Source: open(...); Total lines: 595\nL0: package lint\nL405: suggestionsTitle := fmt.Sprin...",
      "Total lines: 595\nL300: earlier window",
    ];
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ output: outputs.shift() }), {
          status: 200,
        }),
    );
    const result = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-1",
      model: "gpt-test",
      operation: "fetch",
      input: { url: "https://example.com/lint.go", max_length: 1000 },
      settings: normalizeCoreWebAccessSettings(),
      fetch: fetch as typeof globalThis.fetch,
      retainOutput: () => "/tmp/partial.txt",
    });
    expect(result.output_warning).toContain("did not advance");
    expect(result.output_warning).toContain(
      "INCOMPLETE: retrieved lines up to L405 of 595",
    );
    expect(result.output_warning).toContain("Lines L406-L594 are unavailable");
    expect(result.output_warning).toContain("another approved web transport");
  });

  it("does not report missing lines when a stalled page already reached the total", async () => {
    const outputs = ["Total lines: 2\nL0: zero\nL1: one", "Internal Error ()"];
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ output: outputs.shift() }), {
          status: 200,
        }),
    );
    const result = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-1",
      model: "gpt-test",
      operation: "fetch",
      input: { url: "https://example.com/", max_length: 5 },
      settings: normalizeCoreWebAccessSettings(),
      fetch: fetch as typeof globalThis.fetch,
      retainOutput: () => "/tmp/complete.txt",
    });
    expect(result.output_warning ?? "").not.toContain("INCOMPLETE");
  });

  it.each([undefined, "GetOwnedGames"])(
    "fails for hosted fallback when an explicit start line is ignored (find: %s)",
    async (find) => {
      const fetch = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              output:
                "Total lines: 900\nL0: navigation\nL3: more navigation L800: collapsed marker",
            }),
            { status: 200 },
          ),
      );
      await expect(
        executeCodexStandaloneWeb({
          auth,
          sessionId: "session-1",
          model: "gpt-test",
          operation: "fetch",
          input: { url: "https://example.com/", start_line: 360, find },
          settings: normalizeCoreWebAccessSettings(),
          fetch: fetch as typeof globalThis.fetch,
          retainOutput: () => "/tmp/retained.txt",
        }),
      ).rejects.toThrow("provider_page_focus_unavailable");
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("fails for hosted fallback when find cannot get past repeated navigation", async () => {
    const output =
      'Source: find({"pattern":"Identity headers"}); Total lines: 495\nL0: navigation\nL363: introduction';
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ output }), { status: 200 }),
    );
    await expect(
      executeCodexStandaloneWeb({
        auth,
        sessionId: "session-focus",
        model: "gpt-test",
        operation: "fetch",
        input: { url: "https://example.com/docs", find: "Identity headers" },
        settings: normalizeCoreWebAccessSettings(),
        fetch,
        retainOutput: () => "/tmp/retained.txt",
      }),
    ).rejects.toThrow("provider_page_focus_unavailable");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("retains only new line blocks from an overlapping final page", async () => {
    const outputs = [
      "Total lines: 4\nL0: zero\nL1: one",
      "Total lines: 4\nL0: zero\nL1: one\nL2: two\nwrapped text\nL3: three",
    ];
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ output: outputs.shift() }), {
          status: 200,
        }),
    );
    const retainOutput = vi.fn(() => "/tmp/retained.txt");
    const result = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-1",
      model: "gpt-test",
      operation: "fetch",
      input: { url: "https://example.com/", max_length: 1000 },
      settings: normalizeCoreWebAccessSettings(),
      fetch: fetch as typeof globalThis.fetch,
      retainOutput,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(retainOutput).toHaveBeenCalledWith(
      "Total lines: 4\nL0: zero\nL1: one\n\nL2: two\nwrapped text\nL3: three",
    );
    expect(result.next_start_line).toBeUndefined();
    expect(result.output_warning).not.toContain("did not advance");
  });

  it("stops an unnumbered continuation without claiming the page is complete", async () => {
    const outputs = [
      "Total lines: 10\nL0: zero",
      "provider returned an unrelated answer",
    ];
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ output: outputs.shift() }), {
          status: 200,
        }),
    );
    const retainOutput = vi.fn(() => "/tmp/retained.txt");
    const result = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-1",
      model: "gpt-test",
      operation: "fetch",
      input: { url: "https://example.com/" },
      settings: normalizeCoreWebAccessSettings(),
      fetch: fetch as typeof globalThis.fetch,
      retainOutput,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(retainOutput).toHaveBeenCalledWith("Total lines: 10\nL0: zero");
    expect(result.output_warning).toContain("did not advance");
    expect(result.next_start_line).toBeUndefined();
  });

  it("returns a recoverable start line when retained output cannot be saved", async () => {
    const outputs = [
      "Total lines: 4\nL0: zero\nL1: one",
      "Total lines: 4\nL2: two\nL3: three",
    ];
    let requestCount = 0;
    const result = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-1",
      model: "gpt-test",
      operation: "fetch",
      input: { url: "https://example.com", max_length: 5 },
      settings: normalizeCoreWebAccessSettings(),
      fetch: (async () =>
        new Response(
          JSON.stringify({ output: outputs[requestCount++], results: [] }),
          { status: 200 },
        )) as typeof globalThis.fetch,
      retainOutput: () => null,
    });

    expect(result).toMatchObject({
      content_truncated: true,
      next_start_line: 2,
      output_warning: expect.stringContaining("could not be retained"),
    });
  });

  it("maps explicit start_line to the provider open command", () => {
    const prepared = prepareCodexStandaloneWebRequest({
      sessionId: "session-1",
      model: "gpt-test",
      operation: "fetch",
      input: { url: "https://example.com", start_line: 42 },
      settings: normalizeCoreWebAccessSettings(),
    });

    expect(prepared.body).toMatchObject({
      commands: { open: [{ ref_id: "https://example.com/", lineno: 42 }] },
    });
  });
});

describe("Codex standalone web API features", () => {
  const searchResponse = (results: Array<Record<string, string>>) =>
    vi.fn(
      async () =>
        new Response(JSON.stringify({ output: "search output", results }), {
          status: 200,
        }),
    );

  it("reuses one provider request id for every call in a session", () => {
    const search = prepareCodexStandaloneWebRequest({
      sessionId: "session-stable",
      model: "gpt-test",
      operation: "search",
      input: { query: "one" },
      settings: normalizeCoreWebAccessSettings(),
    });
    const fetch = prepareCodexStandaloneWebRequest({
      sessionId: "session-stable",
      model: "gpt-test",
      operation: "fetch",
      input: { url: "https://example.com" },
      settings: normalizeCoreWebAccessSettings(),
    });
    expect(search.body.id).toBe("session-stable:web");
    expect(fetch.body.id).toBe("session-stable:web");
  });

  it("sends extra queries in one search_query command", () => {
    const prepared = prepareCodexStandaloneWebRequest({
      sessionId: "session-1",
      model: "gpt-test",
      operation: "search",
      input: {
        query: "rust release notes",
        queries: ["node release date", "rust release notes", " ", 7],
        max_results: 4,
      },
      settings: normalizeCoreWebAccessSettings(),
    });
    expect(prepared.body.commands).toMatchObject({
      search_query: [{ q: "rust release notes" }, { q: "node release date" }],
    });
    expect(prepared.maxResults).toBe(8);
    expect(prepared.query).toBe("rust release notes; node release date");
    expect(JSON.stringify(prepared.body.input)).toContain("each of these");
  });

  it("caps the query count and total visible results", () => {
    const prepared = prepareCodexStandaloneWebRequest({
      sessionId: "session-1",
      model: "gpt-test",
      operation: "search",
      input: { query: "q0", queries: ["q1", "q2", "q3", "q4", "q5", "q6"] },
      settings: normalizeCoreWebAccessSettings(),
    });
    expect(
      (prepared.body.commands as { search_query: unknown[] }).search_query,
    ).toHaveLength(5);
    expect(prepared.maxResults).toBe(20);
  });

  it("sends a configured approximate location as user_location only", () => {
    const located = prepareCodexStandaloneWebRequest({
      sessionId: "session-1",
      model: "gpt-test",
      operation: "search",
      input: { query: "weather" },
      settings: normalizeCoreWebAccessSettings({
        approximateLocation: {
          country: "au",
          city: "Cairns",
          timezone: "Australia/Brisbane",
        },
      }),
    });
    expect(located.body.settings).toMatchObject({
      user_location: {
        type: "approximate",
        country: "AU",
        city: "Cairns",
        timezone: "Australia/Brisbane",
      },
    });
    const unlocated = prepareCodexStandaloneWebRequest({
      sessionId: "session-1",
      model: "gpt-test",
      operation: "search",
      input: { query: "weather" },
      settings: normalizeCoreWebAccessSettings({ approximateLocation: {} }),
    });
    expect(unlocated.body.settings).not.toHaveProperty("user_location");
  });

  it("fills unset location fields from the detected system location", () => {
    detectedLocation.value = { country: "AU", timezone: "Australia/Brisbane" };
    try {
      const search = (
        input: Parameters<typeof normalizeCoreWebAccessSettings>[0],
      ) =>
        prepareCodexStandaloneWebRequest({
          sessionId: "session-1",
          model: "gpt-test",
          operation: "search",
          input: { query: "weather" },
          settings: normalizeCoreWebAccessSettings(input),
        }).body.settings as Record<string, unknown>;

      expect(search({}).user_location).toEqual({
        type: "approximate",
        country: "AU",
        timezone: "Australia/Brisbane",
      });
      expect(
        search({ approximateLocation: { city: "Cairns" } }).user_location,
      ).toEqual({
        type: "approximate",
        country: "AU",
        timezone: "Australia/Brisbane",
        city: "Cairns",
      });
      // A configured country replaces detection entirely.
      expect(
        search({ approximateLocation: { country: "GB" } }).user_location,
      ).toEqual({ type: "approximate", country: "GB" });
      expect(search({ detectApproximateLocation: false })).not.toHaveProperty(
        "user_location",
      );
    } finally {
      detectedLocation.value = undefined;
    }
  });

  it("selects the Codex conversation window", () => {
    const longAssistant = "a".repeat(5_000);
    expect(
      selectCodexWebConversation([
        { role: "user", text: "old question" },
        { role: "assistant", text: "old answer" },
        { role: "user", text: "previous question" },
        { role: "assistant", text: longAssistant },
        { role: "assistant", text: "dropped after budget" },
        { role: "user", text: "current question" },
        { role: "assistant", text: "current commentary" },
      ]),
    ).toEqual([
      { role: "user", text: "previous question" },
      { role: "assistant", text: `${"a".repeat(4_000)}…` },
      { role: "user", text: "current question" },
    ]);
    expect(
      selectCodexWebConversation([{ role: "assistant", text: "no user" }]),
    ).toEqual([]);
  });

  it("puts the conversation before the operation prompt", () => {
    const prepared = prepareCodexStandaloneWebRequest({
      sessionId: "session-1",
      model: "gpt-test",
      operation: "search",
      input: { query: "codex search client" },
      settings: normalizeCoreWebAccessSettings(),
      conversation: [
        { role: "user", text: "We build a VS Code extension." },
        { role: "assistant", text: "Compared the client upstream." },
        { role: "user", text: "Find the search client source." },
      ],
    });
    const input = prepared.body.input as Array<{
      role: string;
      content: Array<{ type: string; text: string }>;
    }>;
    expect(input.map((item) => item.role)).toEqual([
      "user",
      "assistant",
      "user",
      "user",
    ]);
    expect(input[1]!.content[0]).toEqual({
      type: "output_text",
      text: "Compared the client upstream.",
    });
    expect(input[3]!.content[0]!.text).toContain("codex search client");
  });

  it("lists result ids and opens a result by id after the domain check", async () => {
    const settings = normalizeCoreWebAccessSettings({
      blockedDomains: ["blocked.example.com"],
    });
    const result = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-refs",
      model: "gpt-test",
      operation: "search",
      input: { query: "docs" },
      settings,
      resultReferences: true,
      fetch: searchResponse([
        {
          ref_id: "turn2search0",
          url: "https://docs.example.com/guide",
          title: "Guide",
        },
      ]) as typeof globalThis.fetch,
    });
    expect(result.content).toContain("Result id: turn2search0");

    let sentBody: Record<string, unknown> | undefined;
    const pageFetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ output: "Guide body text" }), {
        status: 200,
      });
    });
    const page = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-refs",
      model: "gpt-test",
      operation: "fetch",
      input: { url: "turn2search0" },
      settings,
      resultReferences: true,
      fetch: pageFetch as typeof globalThis.fetch,
    });
    expect(sentBody?.commands).toMatchObject({
      open: [{ ref_id: "https://docs.example.com/guide" }],
    });
    expect(page.activities[0]?.url).toBe("https://docs.example.com/guide");
  });

  it("rejects unknown and opted-out result ids before any request", async () => {
    const fetchNever = vi.fn() as unknown as typeof globalThis.fetch;
    const base = {
      auth,
      model: "gpt-test",
      operation: "fetch" as const,
      input: { url: "turn9search9" },
      settings: normalizeCoreWebAccessSettings(),
      fetch: fetchNever,
    };
    await expect(
      executeCodexStandaloneWeb({
        ...base,
        sessionId: "session-unknown",
        resultReferences: true,
      }),
    ).rejects.toThrow("Unknown web result id turn9search9");
    await expect(
      executeCodexStandaloneWeb({ ...base, sessionId: "session-unknown" }),
    ).rejects.toThrow("not supported here");
    expect(fetchNever).not.toHaveBeenCalled();
  });

  it("gives each query its share when results arrive grouped by query", async () => {
    // Shape of a live two-query response: the first query's results, then
    // the second query's, then mixed extras, with no query attribution.
    const codex = (n: number) => ({
      ref_id: `turn0search${n}`,
      url: `https://github.com/openai/codex/blob/main/f${n}.rs`,
      title: `codex search source ${n}`,
    });
    const result = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-share",
      model: "gpt-test",
      operation: "search",
      input: {
        query: "openai codex search source",
        queries: ["Cairns weather this weekend"],
        max_results: 3,
      },
      settings: normalizeCoreWebAccessSettings(),
      fetch: searchResponse([
        ...[0, 1, 2, 3, 4, 5].map(codex),
        {
          ref_id: "turn0search6",
          url: "https://weather.example.com/cairns",
          title: "Cairns weather",
        },
        {
          ref_id: "turn0search7",
          url: "https://tutiempo.example.com/cairns/weekend",
          title: "The weather on the weekend in Cairns",
        },
        {
          ref_id: "turn0news8",
          url: "https://news.example.com/unrelated",
          title: "Unrelated headline",
        },
      ]) as typeof globalThis.fetch,
    });
    const urls = result.citations.map((citation) => citation.url);
    expect(urls).toEqual([
      "https://github.com/openai/codex/blob/main/f0.rs",
      "https://github.com/openai/codex/blob/main/f1.rs",
      "https://github.com/openai/codex/blob/main/f2.rs",
      "https://github.com/openai/codex/blob/main/f3.rs",
      "https://weather.example.com/cairns",
      "https://tutiempo.example.com/cairns/weekend",
    ]);
  });

  it("does not list result ids unless the caller opts in", async () => {
    const result = await executeCodexStandaloneWeb({
      auth,
      sessionId: "session-no-refs",
      model: "gpt-test",
      operation: "search",
      input: { query: "docs" },
      settings: normalizeCoreWebAccessSettings(),
      fetch: searchResponse([
        { ref_id: "turn0search0", url: "https://a.example.com", title: "A" },
      ]) as typeof globalThis.fetch,
    });
    expect(result.content).not.toContain("Result id");
  });
});
