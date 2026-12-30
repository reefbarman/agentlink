import type { CoreModelBackend } from "@agentlink/core";
import { describe, expect, it } from "vitest";

import {
  describeToolInput,
  redactSecrets,
  withToolInputLog,
} from "./toolInputLog.js";

describe("the tool input log", () => {
  it("removes credentials and keeps what the tool was asked to do", () => {
    const secret = "s3cr3t-value-that-must-not-appear";
    for (const text of [
      `curl -H "Authorization: Bearer ${secret}" https://example.com`,
      `git clone https://user:${secret}@github.com/a/b`,
      `DEPLOY_KEY=${secret} npm run deploy`,
      `mysql --password ${secret}`,
      `login --token=${secret}`,
      `{"api_key": "${secret}"}`,
      `curl -u alice:${secret} https://example.com`,
      `curl -sSu alice:${secret} https://example.com`,
      `curl --user "alice:${secret}" https://example.com`,
      `curl -H 'Cookie: session=${secret}' https://example.com`,
      `curl -b session=${secret} https://example.com`,
      `curl -H "X-Api-Key: ${secret}" https://example.com`,
      `-----BEGIN PRIVATE KEY-----\n${secret}\n-----END PRIVATE KEY-----`,
    ]) {
      const redacted = redactSecrets(text);
      expect(redacted, text).not.toContain(secret);
      expect(redacted, text).toContain("[REDACTED]");
    }
    expect(redactSecrets(`echo ghp_${"a1".repeat(18)}`)).toBe(
      "echo [REDACTED]",
    );
    for (const text of [
      "grep -rn 'tokenCount|maxTokens' src/tokens.ts",
      "git push -u origin main && sort -u list.txt",
      "git checkout -b fix/clock",
    ]) {
      expect(redactSecrets(text)).toBe(text);
    }
  });

  it("describes an input by field, without file contents or secret values", () => {
    expect(
      JSON.parse(
        describeToolInput({
          path: "src/a.ts",
          content: "const password = 'x';",
          env: { ANYTHING: "hidden" },
          password: "hidden",
          regex: "(a+)+$",
          max_results: 5,
        }),
      ),
    ).toEqual({
      path: "src/a.ts",
      content: "[21 characters]",
      env: { ANYTHING: "[REDACTED]" },
      password: "[REDACTED]",
      regex: "(a+)+$",
      max_results: 5,
    });
    const long = describeToolInput({ command: "x".repeat(50_000) });
    expect(long.length).toBeLessThan(500);
    expect(long).toContain("[50000 characters]");
  });

  it("logs a call before anything runs it", async () => {
    const order: string[] = [];
    const backend = {
      providerId: "fake",
      async *stream() {
        yield {
          type: "tool_done",
          toolCallId: "call-1",
          toolName: "search_files",
          input: { regex: "(a+)+$" },
        };
      },
    } as unknown as CoreModelBackend;
    const logged = withToolInputLog(backend, (line) => order.push(line));
    for await (const event of logged.stream({} as never, {} as never)) {
      order.push(event.type);
    }
    expect(order).toEqual([
      'Tool search_files (call-1): {"regex":"(a+)+$"}',
      "tool_done",
    ]);
    expect(logged.providerId).toBe("fake");
  });
});
