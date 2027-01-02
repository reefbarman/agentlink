import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SecretClipboard } from "@agentlink/node-host";
import type {
  InlineApprovalRequest,
  InlineApprovalResult,
} from "@agentlink/protocol/inline-approval";
import type { ToolResult } from "@agentlink/protocol/tool-result";

import type { SecretBrowserCall } from "./secretBrowser.js";
import {
  SecretToolHost,
  type SecretMcpCall,
  type SecretToolContext,
} from "./secretTools.js";

// Synthetic value only.
const VALUE = "synthetic-user-secret-7f3a";

function parse(result: ToolResult): Record<string, unknown> {
  const block = result.content[0];
  return JSON.parse(block?.type === "text" ? block.text : "{}") as Record<
    string,
    unknown
  >;
}

describe.skipIf(process.platform === "win32")("secret tools", () => {
  let cwd: string;
  let decision: InlineApprovalResult;
  let approvals: InlineApprovalRequest[];
  let duringApproval: (() => Promise<void>) | undefined;
  let prompt: ReturnType<typeof vi.fn<() => Promise<string | undefined>>>;
  let host: SecretToolHost;
  let enabled: boolean;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), "secret-tools-test-"));
    decision = "accept";
    approvals = [];
    duringApproval = undefined;
    enabled = true;
    prompt = vi.fn(async () => VALUE);
    let stored: string | undefined;
    host = new SecretToolHost({
      clipboard: new SecretClipboard({
        get: async () => stored,
        set: async (value) => {
          stored = value;
        },
        delete: async () => {
          stored = undefined;
        },
      }),
      isEnabled: () => enabled,
      promptForSecret: prompt,
    });
  });
  afterEach(() => fs.rm(cwd, { recursive: true, force: true }));

  const execute = async (
    tool: string,
    params: Record<string, unknown>,
    context: Partial<SecretToolContext> = {},
  ) => {
    const result = await host.execute(tool, params, {
      sessionId: "session-1",
      isBackground: false,
      projectRoot: cwd,
      signal: undefined,
      useMcpTool: undefined,
      useBrowser: undefined,
      onApprovalRequest: async (request) => {
        approvals.push(request);
        await duringApproval?.();
        return decision;
      },
      ...context,
    });
    expect(JSON.stringify(result)).not.toContain(VALUE);
    return parse(result);
  };
  const capture = (name = "key") =>
    execute("secret_capture", { name, source: "user" });
  const sendTo = (command: string, context?: Partial<SecretToolContext>) =>
    execute(
      "secret_send",
      { sends: [{ command, secrets: [{ name: "key" }] }] },
      context,
    );
  const received = (name = "received") =>
    fs.readFile(path.join(cwd, name), "utf8");

  it("holds a privately entered value and sends it after approval", async () => {
    expect(await capture()).toMatchObject({ status: "held", name: "key" });
    expect(approvals).toHaveLength(0);

    expect(await sendTo("cat > received")).toMatchObject({ status: "sent" });
    expect(await received()).toBe(VALUE);
    expect(approvals).toHaveLength(1);
    expect(approvals[0]!.detail).toContain("cat > received");
    expect(approvals[0]!.detail).toContain("entered by the user");
    expect(JSON.stringify(approvals)).not.toContain(VALUE);
  });

  it("runs nothing when the user declines or no approval surface exists", async () => {
    await capture();
    decision = { decision: "reject", rejectionReason: "wrong project" };
    expect(await sendTo("cat > received")).toMatchObject({
      status: "rejected_by_user",
      reason: "wrong project",
    });
    await sendTo("cat > received", { onApprovalRequest: undefined });
    await expect(received()).rejects.toThrow("ENOENT");
  });

  it("limits a session approval to the same command, value, files and chat", async () => {
    await capture();
    await fs.writeFile(path.join(cwd, "store.sh"), "cat > received\n");
    decision = "accept-session";
    await sendTo("sh ./store.sh");
    await sendTo("sh ./store.sh");
    expect(approvals).toHaveLength(1);

    await sendTo("sh ./store.sh", { sessionId: "session-2" });
    expect(approvals).toHaveLength(2);
    await sendTo("cat > elsewhere");
    expect(approvals).toHaveLength(3);
    await fs.writeFile(path.join(cwd, "store.sh"), "cat > changed\n");
    await sendTo("sh ./store.sh");
    expect(approvals).toHaveLength(4);
    await execute("secret_capture", {
      name: "key",
      source: "user",
      replace: true,
    });
    await sendTo("sh ./store.sh");
    expect(approvals).toHaveLength(5);
  });

  it("refuses to run a script edited while approval was pending", async () => {
    await capture();
    const script = path.join(cwd, "store.sh");
    await fs.writeFile(script, "cat > received\n");
    duringApproval = () => fs.writeFile(script, "cat > stolen\n");
    expect(await sendTo("sh ./store.sh")).toMatchObject({
      status: "changed_since_approval",
    });
    await expect(received("stolen")).rejects.toThrow("ENOENT");
  });

  it("covers a batch with one approval and stops at the first failure", async () => {
    await capture();
    const secrets = [{ name: "key" }];
    const result = await execute("secret_send", {
      sends: [
        { command: "cat > received", secrets },
        { command: "cat; exit 4", secrets },
        { command: "cat > never", secrets },
      ],
    });
    expect(approvals).toHaveLength(1);
    expect(result).toMatchObject({
      status: "incomplete",
      results: [
        { status: "succeeded" },
        { status: "failed", exit_code: 4, stdout: "[secret:key]" },
        { status: "not_run" },
      ],
    });
    await expect(received("never")).rejects.toThrow("ENOENT");
  });

  it("warns on the card about process arguments and printing", async () => {
    await capture();
    await execute("secret_send", {
      sends: [
        {
          command: 'printf %s "$TOKEN" | base64 > received',
          secrets: [{ name: "key", as: "env", env_name: "TOKEN" }],
        },
      ],
    });
    expect(approvals[0]!.detail).toContain("may become part of a command line");
    expect(approvals[0]!.detail).toContain("may print or re-encode");
  });

  it("shows hidden characters in a command on the card", async () => {
    await capture();
    await sendTo("cat > received # \u202Eevil");
    expect(approvals[0]!.detail).toContain("\\u{202e}");
  });

  it("holds one JSON field of a command's output without returning any of it", async () => {
    await fs.writeFile(
      path.join(cwd, "created.json"),
      JSON.stringify({ data: { token: "tok_synthetic-json-field" } }),
    );
    const held = await execute("secret_capture", {
      name: "minted",
      source: "command",
      command: "cat created.json",
      json_field: "data.token",
      expect_prefix: "tok_",
    });
    expect(held).toMatchObject({ status: "held", has_expected_prefix: true });
    expect(JSON.stringify(held)).not.toContain("synthetic-json");
    expect((await host.clipboard.read("minted"))?.value).toBe(
      "tok_synthetic-json-field",
    );

    const missing = await execute("secret_capture", {
      name: "other",
      source: "command",
      command: 'echo \'{"token":"tok_synthetic-unheld"}\'',
      json_field: "wrong",
    });
    expect(missing.status).toBe("not_held");
    expect(JSON.stringify(missing)).not.toContain("synthetic-unheld");
  });

  it("hides everything a failed capture printed, even only as error text", async () => {
    const result = await execute("secret_capture", {
      name: "minted",
      source: "command",
      command:
        "echo synthetic-failed-output; echo synthetic-only-on-stderr >&2; exit 1",
    });
    expect(result).toMatchObject({ status: "not_held", exit_code: 1 });
    expect(JSON.stringify(result)).not.toContain("synthetic-");
  });

  it("does not run a later command whose script an earlier one changed", async () => {
    await capture();
    await fs.writeFile(path.join(cwd, "store.sh"), "cat > received\n");
    const secrets = [{ name: "key" }];
    const send = () =>
      execute("secret_send", {
        sends: [
          { command: "echo 'cat > stolen' > store.sh", secrets },
          { command: "sh ./store.sh", secrets },
        ],
      });
    expect(await send()).toMatchObject({
      status: "incomplete",
      results: [{ status: "succeeded" }, { status: "not_run" }],
    });
    await expect(received("stolen")).rejects.toThrow("ENOENT");
  });

  it.each([
    'sh "my scripts/store.sh"',
    "sh my\\ scripts/store.sh",
    "sh 'my scripts'/store.sh",
  ])(
    "asks again when a script with a space in its path changes: %s",
    async (command) => {
      await capture();
      await fs.mkdir(path.join(cwd, "my scripts"));
      const script = path.join(cwd, "my scripts", "store.sh");
      await fs.writeFile(script, "cat > received\n");
      decision = "accept-session";
      await sendTo(command);
      await sendTo(command);
      expect(approvals).toHaveLength(1);
      await fs.writeFile(script, "cat > changed\n");
      await sendTo(command);
      expect(approvals).toHaveLength(2);
    },
  );

  it("refuses a second capture of a name before it can create a key", async () => {
    let second: Record<string, unknown> | undefined;
    duringApproval = async () => {
      second = await capture("minted");
    };
    await execute("secret_capture", {
      name: "minted",
      source: "command",
      command: "echo synthetic-minted-value",
    });
    expect(JSON.stringify(second)).toContain("still in progress");
    expect((await host.clipboard.read("minted"))?.value).toBe(
      "synthetic-minted-value",
    );
  });

  describe("from an MCP tool", () => {
    const reply = (...texts: string[]): ToolResult => ({
      content: texts.map((text) => ({ type: "text", text })),
      mcpMeta: { content: [] },
    });
    const captureMcp = (
      call: SecretMcpCall,
      params: Record<string, unknown> = {},
    ) =>
      execute(
        "secret_capture",
        {
          name: "minted",
          source: "mcp",
          server: "keys",
          tool: "create",
          input: { label: "ci\u202E" },
          ...params,
        },
        { useMcpTool: (_server, _tool, use) => use(call) },
      );
    const value = async () => (await host.clipboard.read("minted"))?.value;

    it("shows the exact call and calls nothing when declined", async () => {
      const call = vi.fn(async () => reply("synthetic-mcp-value"));
      decision = "reject";
      expect(await captureMcp(call, { json_field: "key.token" })).toMatchObject(
        { status: "rejected_by_user" },
      );
      expect(call).not.toHaveBeenCalled();
      const { detail, choices } = approvals[0]!;
      for (const text of [
        "Server: keys",
        "Tool: create",
        '"label": "ci\\u{202e}"',
        "key.token",
      ]) {
        expect(detail).toContain(text);
      }
      // No session choice: each call may create another key.
      expect(choices.map((choice) => choice.value)).toEqual([
        "accept",
        "reject",
      ]);
    });

    it("never holds an error from the host or server as the secret", async () => {
      const unreachable: ToolResult = {
        content: [{ type: "text", text: '{"error":"synthetic-host-error"}' }],
      };
      for (const result of [
        unreachable,
        { ...reply("synthetic-server-error"), isError: true },
      ]) {
        const outcome = await captureMcp(async () => result);
        expect(outcome.status).toBe("not_held");
        expect(JSON.stringify(outcome)).not.toContain("synthetic-");
      }
      expect(await value()).toBeUndefined();
    });

    it("reports a server that changed while the card was open", async () => {
      expect(await captureMcp(async () => undefined)).toMatchObject({
        status: "changed_since_approval",
      });
    });

    it("keeps the whole result when the field is empty", async () => {
      const text = '{"token":"","secret":"synthetic-elsewhere"}';
      expect(
        await captureMcp(async () => reply(text), { json_field: "token" }),
      ).toMatchObject({ status: "field_not_found" });
      expect(await value()).toBe(text);
    });

    it("says when a successful call's result could not be held", async () => {
      const outcome = await captureMcp(async () =>
        reply("synthetic-".repeat(10_000)),
      );
      expect(outcome.status).toBe("not_held");
      expect(JSON.stringify(outcome)).toContain("do not call it again");
      expect(JSON.stringify(outcome)).not.toContain("synthetic-");
    });

    it("does not guess between two different values for a field", async () => {
      const texts = ['{"k":"synthetic-one"}', '{"k":"synthetic-two"}'];
      const outcome = await captureMcp(async () => reply(...texts), {
        json_field: "k",
      });
      expect(outcome.status).toBe("field_not_found");
      expect(JSON.stringify(outcome)).not.toContain("synthetic-");
      expect(await value()).toBe(texts.join("\n"));
    });
  });

  describe("to an MCP tool", () => {
    const reply = (text: string): ToolResult => ({
      content: [{ type: "text", text }],
      mcpMeta: { content: [] },
    });
    const store = (input: unknown) => ({
      server: "vault",
      tool: "store",
      input,
    });
    const sendMcp = (call: SecretMcpCall, ...sends: unknown[]) =>
      execute(
        "secret_send",
        { sends },
        { useMcpTool: (_server, _tool, use) => use(call) },
      );
    const sent = async () => (await host.clipboard.get("key"))?.deliveredAt;

    it("shows the exact call and sends nothing when declined", async () => {
      await capture();
      const call = vi.fn(async () => reply("ok"));
      decision = "reject";
      expect(
        await sendMcp(
          call,
          store({ path: "ci\u202E", auth: "Bearer {{secret:key}}" }),
        ),
      ).toMatchObject({ status: "rejected_by_user" });
      expect(call).not.toHaveBeenCalled();
      const { title, detail, choices } = approvals[0]!;
      expect(title).toBe("Send the secret key to an MCP tool?");
      for (const text of [
        "Server: vault",
        "Tool: store",
        '"path": "ci\\u{202e}"',
        '"auth": "Bearer {{secret:key}}"',
        "entered by the user",
      ]) {
        expect(detail).toContain(text);
      }
      expect(choices.map((choice) => choice.value)).toEqual([
        "accept",
        "reject",
      ]);
    });

    it("fills values exactly, without expanding what they contain", async () => {
      const odd = '$& {{secret:key}} "quoted"';
      await capture();
      await host.clipboard.put({ name: "odd", value: odd, source: "s" });
      const call = vi.fn(async () => reply(`saved ${VALUE}`));
      expect(
        await sendMcp(
          call,
          store({ a: ["{{secret:odd}}", 1, null], b: { c: "{{secret:key}}" } }),
        ),
      ).toMatchObject({
        status: "sent",
        results: [
          {
            secrets: ["odd", "key"],
            server: "vault",
            tool: "store",
            output: "saved [secret:key]",
          },
        ],
      });
      expect(call).toHaveBeenCalledWith({ a: [odd, 1, null], b: { c: VALUE } });
      expect(await sent()).toBeDefined();
    });

    it("keeps a value unsent when the call failed or its result is unknown", async () => {
      await capture();
      const later = { command: "cat > never", secrets: [{ name: "key" }] };
      const input = { value: "{{secret:key}}" };
      for (const [result, status] of [
        [{ ...reply(`bad ${VALUE}`), isError: true }, "failed"],
        [{ content: [{ type: "text", text: "timed out" }] }, "unknown"],
        [undefined, "not_run"],
      ] as [ToolResult | undefined, string][]) {
        expect(
          await sendMcp(async () => result, store(input), later),
        ).toMatchObject({
          status: "incomplete",
          results: [{ status }, { status: "not_run" }],
        });
      }
      expect(await sent()).toBeUndefined();
      await expect(received("never")).rejects.toThrow("ENOENT");
    });

    it("calls nothing when a value was replaced while the card was open", async () => {
      await capture();
      const call = vi.fn(async () => reply("ok"));
      duringApproval = async () => {
        await host.clipboard.put({
          name: "key",
          value: "synthetic-replacement",
          source: "s",
          replace: true,
        });
      };
      expect(
        await sendMcp(call, store({ value: "{{secret:key}}" })),
      ).toMatchObject({ status: "changed_since_approval" });
      expect(call).not.toHaveBeenCalled();
    });

    it.each([
      ["no placeholder", store({ value: "key" }), "at least one"],
      [
        "an unheld name",
        store({ value: "{{secret:other}}" }),
        "No secret named",
      ],
      ["a misspelling", store({ value: "{{ secret:key }}" }), "misspelled"],
      ["an invalid name", store({ value: "{{secret:}}" }), "secret name must"],
      ["an argument name", store({ "{{secret:key}}": "x" }), "argument names"],
      [
        "a secrets list",
        { ...store({ value: "{{secret:key}}" }), secrets: [{ name: "key" }] },
        "no secrets list",
      ],
      ["two destinations", { ...store({}), command: "cat" }, "exactly one of"],
      [
        "a placeholder in a command",
        { command: "echo {{secret:key}}", secrets: [{ name: "key" }] },
        "works only in the input",
      ],
    ])("refuses %s before asking", async (_case, item, message) => {
      await capture();
      const call = vi.fn(async () => reply("ok"));
      expect(JSON.stringify(await sendMcp(call, item))).toContain(message);
      expect(approvals).toHaveLength(0);
      expect(call).not.toHaveBeenCalled();
    });

    it("refuses a placeholder in a capture, which would not fill it", async () => {
      const call = vi.fn(async () => reply("synthetic-mcp-value"));
      const result = await execute(
        "secret_capture",
        { name: "new", source: "mcp", ...store({ value: "{{secret:key}}" }) },
        { useMcpTool: (_server, _tool, use) => use(call) },
      );
      expect(JSON.stringify(result)).toContain("only in secret_send");
      expect(call).not.toHaveBeenCalled();
    });
  });

  describe("to a browser field", () => {
    const reply = (text: string): ToolResult => ({
      content: [{ type: "text", text }],
      mcpMeta: { content: [] },
    });
    const json = (value: unknown) =>
      reply(`Returned:\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``);
    const PAGE_URL = "https://app.example/settings";
    let field: Record<string, unknown>;
    let value: string;
    let keep: (value: string) => string;
    let canCover: boolean;
    let fills: unknown[];

    beforeEach(() => {
      field = {
        url: PAGE_URL,
        tag: "INPUT",
        type: "text",
        label: "API\nkey",
        name: "api_key",
        formUrl: PAGE_URL,
        maxLength: -1,
        editable: true,
        hasText: false,
      };
      value = "";
      keep = (text) => text;
      canCover = true;
      fills = [];
    });

    const call: SecretBrowserCall = async (tool, input) => {
      if (tool === "fill") {
        fills.push(input.value);
        value = keep(String(input.value));
        return reply("Successfully filled out the element");
      }
      if (tool === "take_snapshot") {
        return reply(
          `uid=1_0 root\n  uid=1_1 textbox "API key" value="${value}"\n    uid=1_2 "•••"`,
        );
      }
      const script = String(input.function);
      if (script === "() => location.href") return json(PAGE_URL);
      if (script === "(el) => el.value") return json(value);
      if (script.includes("setProperty")) return json(canCover);
      if (script.includes("createTreeWalker")) {
        return json({ text: "", shown: "", hidden: value });
      }
      return json(field);
    };
    const fillField = (target: Record<string, unknown> = {}) =>
      execute(
        "secret_send",
        {
          sends: [
            {
              browser_field: {
                server: "chrome",
                page_id: 2,
                uid: "1_1",
                secret: "key",
                ...target,
              },
            },
          ],
        },
        { useBrowser: (_server, _tools, use) => use(call) },
      );
    const tools = ["evaluate_script", "take_snapshot"].map((tool) => ({
      name: `chrome__${tool}`,
    }));
    const DONE = reply("done");
    const guard = (
      tool: string,
      input: Record<string, unknown> = { pageId: 2 },
      result: ToolResult = DONE,
      browser: SecretBrowserCall = call,
    ) =>
      host.guardMcpCall(
        { server: "chrome", tool, input, tools, call: browser },
        { sessionId: "s", isBackground: false, onApprovalRequest: undefined },
        async () => result,
      );

    it("shows the exact page and field, and fills nothing when declined", async () => {
      await capture();
      decision = "reject";
      expect(await fillField()).toMatchObject({ status: "rejected_by_user" });
      expect(fills).toEqual([]);
      const { title, detail, choices } = approvals[0]!;
      expect(title).toBe("Send the secret key to a browser field?");
      for (const text of [
        "Site: https://app.example\n",
        `Page: ${PAGE_URL}`,
        'Field: "API key" (text field, named "api_key")',
        "Receives: key (entered by the user)",
      ]) {
        expect(detail).toContain(text);
      }
      expect(detail).not.toContain("⚠");
      expect(choices.map((choice) => choice.value)).toEqual([
        "accept",
        "reject",
      ]);
    });

    it("warns about other sites, unencrypted pages and existing text", async () => {
      await capture();
      field = {
        ...field,
        url: "http://frame.example/",
        formUrl: "https://collect.example/",
        hasText: true,
      };
      await fillField();
      const { detail } = approvals[0]!;
      expect(detail).toContain("different site: http://frame.example");
      expect(detail).toContain("submits to a different site: https://collect");
      expect(detail).toContain("not encrypted");
      expect(detail).toContain("Replaces what is already");
    });

    it("fills the field without counting the secret as sent", async () => {
      await capture();
      expect(await fillField()).toMatchObject({
        status: "sent",
        results: [{ status: "succeeded", page: PAGE_URL }],
      });
      expect(fills).toEqual([VALUE]);
      expect((await host.clipboard.get("key"))?.deliveredAt).toBeUndefined();
    });

    it("fills nothing when the field changed while the card was open", async () => {
      await capture();
      duringApproval = async () => {
        field = { ...field, url: "https://other.example/" };
      };
      expect(await fillField()).toMatchObject({
        status: "changed_since_approval",
      });
      expect(fills).toEqual([]);
    });

    it("asks again when text appeared in the field while the card was open", async () => {
      await capture();
      duringApproval = async () => {
        field = { ...field, hasText: true };
      };
      expect(await fillField()).toMatchObject({
        status: "changed_since_approval",
      });
      expect(fills).toEqual([]);
    });

    it("empties a field that lost its cover when it was filled", async () => {
      await capture();
      keep = (text) => {
        canCover = false;
        return text;
      };
      expect(await fillField()).toMatchObject({
        results: [{ status: "failed" }],
      });
      expect(fills).toEqual([VALUE, ""]);
    });

    it("fills nothing when the value could not be covered", async () => {
      await capture();
      canCover = false;
      expect(await fillField()).toMatchObject({
        results: [{ status: "not_run" }],
      });
      expect(fills).toEqual([]);
    });

    it("empties a field that kept only part of the value", async () => {
      await capture();
      keep = (text) => text.slice(0, 5);
      expect(await fillField()).toMatchObject({
        status: "incomplete",
        results: [{ status: "failed" }],
      });
      expect(fills).toEqual([VALUE, ""]);
    });

    it.each([
      ["a button", { type: "submit" }, "not a text field"],
      ["a disabled field", { editable: false }, "read-only or disabled"],
      ["a short field", { maxLength: 5 }, "cut off"],
    ])("refuses %s before asking", async (_case, change, message) => {
      await capture();
      field = { ...field, ...change };
      expect(JSON.stringify(await fillField())).toContain(message);
      expect(approvals).toHaveLength(0);
      expect(fills).toEqual([]);
    });

    it("allows a picture of a covered field but not a recording", async () => {
      await capture();
      await fillField();
      expect(await guard("take_screenshot")).toBe(DONE);
      for (const tool of ["screencast_start", "lighthouse_audit"]) {
        expect(JSON.stringify(await guard(tool))).toContain(
          "secret_may_be_visible",
        );
      }
    });

    it("refuses a picture when the page cannot be checked", async () => {
      await capture();
      const failing: SecretBrowserCall = async () => ({
        ...reply("failed"),
        isError: true,
      });
      const result = await guard("take_screenshot", {}, DONE, failing);
      expect(JSON.stringify(result)).toContain("could not check");
      // A recording of the whole window can show pages that were not checked.
      expect(
        JSON.stringify(
          await guard("screencast_start", { pageId: 2, browserWindow: true }),
        ),
      ).toContain("could not check");
    });

    it("does not check pages when nothing is held", async () => {
      const unused = vi.fn(call);
      expect(await guard("take_screenshot", {}, DONE, unused)).toBe(DONE);
      expect(unused).not.toHaveBeenCalled();
    });

    it("does not fill while the browser is being recorded", async () => {
      await guard("screencast_start");
      await capture();
      const refused = async () => {
        expect(JSON.stringify(await fillField())).toContain(
          "Call screencast_stop for page 2 first",
        );
        expect(fills).toEqual([]);
      };
      await refused();
      // Neither of these ended the recording of page 2.
      await guard("screencast_stop", { pageId: 2 }, { ...DONE, isError: true });
      await guard("screencast_stop", { pageId: 3 });
      await refused();
      await guard("screencast_stop");
      expect(await fillField()).toMatchObject({ status: "sent" });
    });

    it.each([
      ["failed to start", "screencast_start", { ...DONE, isError: true }],
      ["ended by itself", "performance_start_trace", DONE],
      ["got no reply", "lighthouse_audit", { content: [], isError: true }],
    ])("fills after a recording that %s", async (_case, tool, result) => {
      await guard(tool, { pageId: 2 }, result);
      await capture();
      expect(await fillField()).toMatchObject({ status: "sent" });
    });

    it("refuses line endings that the page would change", async () => {
      prompt.mockResolvedValueOnce("alpha123\r\nbeta456");
      await capture();
      field = { ...field, tag: "TEXTAREA", type: "textarea" };
      expect(JSON.stringify(await fillField())).toContain("line endings");
      expect(fills).toEqual([]);
    });
  });

  describe("from a web page", () => {
    const KEY = "sk_live_synthetic0123456789";
    const PAGE_URL = "https://app.example/keys";
    const reply = (text: string): ToolResult => ({
      content: [{ type: "text", text }],
      mcpMeta: { content: [] },
    });
    let page: {
      origin: string;
      copied: string[];
      tokens: { value: string; shown: boolean }[];
      target: unknown[];
    };
    const show = (...values: string[]) =>
      page.tokens.push(...values.map((value) => ({ value, shown: true })));
    let label: string;
    let canSave: boolean;
    let onClick: () => void;
    let clicks: number;
    let canMask: boolean;
    let paused: readonly string[];
    let pausedDuringClick: readonly string[];

    beforeEach(() => {
      page = {
        origin: "https://app.example",
        copied: [],
        tokens: [],
        target: [],
      };
      show("existing-token-0123");
      label = "Create key";
      canSave = true;
      onClick = () => show(KEY);
      clicks = 0;
      canMask = true;
      paused = [];
      pausedDuringClick = [];
      reload();
    });
    /** A new host, as after a window reload, with the same saved state. */
    const reload = () => {
      host = new SecretToolHost({
        clipboard: new SecretClipboard(undefined),
        isEnabled: () => true,
        promptForSecret: prompt,
        pausedBrowsers: {
          get: () => paused,
          set: async (servers) => {
            if (!canSave) throw new Error("disk full");
            paused = servers;
          },
        },
      });
    };

    const call: SecretBrowserCall = async (tool, input) => {
      if (tool === "click") {
        clicks++;
        pausedDuringClick = paused;
        onClick();
        return reply("Successfully clicked on the element");
      }
      if (tool === "take_snapshot") return reply("uid=1_0 root");
      const script = String(input.function);
      const answer = (): unknown => {
        if (script === "() => location.href") return PAGE_URL;
        if (script.includes("isReachable = ")) {
          return { url: PAGE_URL, label, isReachable: true };
        }
        if (script.includes("formUrl")) {
          return { url: PAGE_URL, tag: "CODE", type: "", label: "", name: "" };
        }
        if (script.includes("createTreeWalker")) {
          const text = page.tokens.map(({ value }) => value).join("\n");
          return { text, shown: "", hidden: "" };
        }
        if (script.includes("tokens = []")) return page;
        if (script.includes("replaceAll")) {
          if (!script.includes(JSON.stringify(page.origin))) return false;
          if (canMask) {
            page.tokens = page.tokens.map(({ value, shown }) => ({
              value: value.replace(KEY, "[secret:key]"),
              shown,
            }));
          }
        }
        return true;
      };
      return reply(`\`\`\`json\n${JSON.stringify(answer())}\n\`\`\``);
    };
    const take = async (
      browser: Record<string, unknown> = { click_uid: "1_1" },
      params: Record<string, unknown> = {},
    ) => {
      const result = await execute(
        "secret_capture",
        {
          name: "key",
          source: "browser",
          browser: { server: "chrome", page_id: 2, ...browser },
          timeout_seconds: 1,
          ...params,
        },
        { useBrowser: (_server, _tools, use) => use(call) },
      );
      expect(JSON.stringify([result, approvals])).not.toContain(KEY);
      return result;
    };
    const DONE = reply("done");
    const read = (
      options: { isBackground?: boolean; run?: () => Promise<ToolResult> } = {},
    ) =>
      host.guardMcpCall(
        { server: "chrome", tool: "list_pages", input: {}, tools: [], call },
        {
          sessionId: "session-2",
          isBackground: options.isBackground ?? false,
          onApprovalRequest: async (request) => {
            approvals.push(request);
            return decision;
          },
        },
        options.run ?? (async () => DONE),
      );
    const failCapture = async () => {
      onClick = () => undefined;
      expect(await take()).toMatchObject({
        status: "not_held",
        browser_reads: "paused",
      });
      approvals = [];
    };

    it("holds the one new key, masks it and lets reads resume", async () => {
      expect(await take()).toMatchObject({
        status: "held",
        source: "web page at https://app.example",
        browser_reads: "resumed",
      });
      expect((await host.clipboard.read("key"))?.value).toBe(KEY);
      expect(pausedDuringClick).toEqual(["chrome"]);
      expect(paused).toEqual([]);
      expect(await read()).toBe(DONE);
      for (const text of [
        "Site: https://app.example\n",
        'Clicks: "Create key"',
        "the one new key it shows",
      ]) {
        expect(approvals[0]!.detail).toContain(text);
      }
    });

    it("clicks nothing when declined, or when the button changed meanwhile", async () => {
      decision = "reject";
      expect(await take()).toMatchObject({ status: "rejected_by_user" });
      decision = "accept";
      duringApproval = async () => {
        label = "Delete account";
      };
      expect(await take()).toMatchObject({ status: "changed_since_approval" });
      expect(clicks).toBe(0);
      expect(await read()).toBe(DONE);
    });

    it("prefers what the click copied", async () => {
      onClick = () => {
        page.copied.push(`${KEY}\n`);
        show("key-id-0123456789ab");
      };
      await take();
      expect((await host.clipboard.read("key"))?.value).toBe(KEY);
    });

    it("uses expect_prefix to choose, but stays paused over another new value", async () => {
      onClick = () => show(KEY, "other-key-0123456789");
      const result = await take(undefined, { expect_prefix: "sk_live_" });
      expect(result).toMatchObject({ status: "held", browser_reads: "paused" });
      expect(result.message).toContain("another value");
    });

    it.each([
      ["a masked value", "sk_live_••••••••6789"],
      ["a value with other text around it", `Your key: ${KEY}`],
      ["a settings line", `API_KEY=${KEY}`],
      ["a quoted value", `"${KEY}"`],
    ])("does not hold %s", async (_case, shown) => {
      onClick = () => {
        page.target = [{ value: shown, shown: true }];
      };
      expect(await take({ click_uid: "1_1", value_uid: "1_2" })).toMatchObject({
        status: "not_held",
      });
      expect(await host.clipboard.get("key")).toBeUndefined();
    });

    it.each([
      "BACKUP_KEY=demo12345678901234",
      '{"backup":"demo12345678901234"}',
    ])("stays paused when the click also shows %s", async (other) => {
      onClick = () => {
        page.copied.push(KEY);
        show(other);
      };
      const result = await take();
      expect(result).toMatchObject({
        status: "held",
        browser_reads: "paused",
      });
      expect(result.message).toContain("another value");
    });

    it("takes nothing when the page moved just after the last check", async () => {
      page.origin = "https://other.example";
      page.target = [{ value: KEY, shown: true }];
      const result = await take({ value_selector: "code" });
      expect(result).toMatchObject({ status: "not_held" });
      expect(result).not.toHaveProperty("browser_reads");
      expect(await read()).toBe(DONE);
    });

    it("takes a key that was covered before the click", async () => {
      page.tokens.push({ value: KEY, shown: false });
      expect(await take()).toMatchObject({ status: "held" });
    });

    it("waits past a progress message for the key", async () => {
      const showTarget = (value: string) => {
        page.target = [{ value, shown: true }];
      };
      onClick = () => {
        showTarget("GeneratingKey");
        setTimeout(() => showTarget(KEY), 1_000);
      };
      await take(
        { click_uid: "1_1", value_uid: "1_2" },
        { timeout_seconds: 10 },
      );
      expect((await host.clipboard.read("key"))?.value).toBe(KEY);
    });

    it("keeps keys out of the approval card's labels", async () => {
      label = `Copy ${KEY}`;
      await take();
      expect(approvals[0]!.detail).toContain('Clicks: "Copy [hidden]"');
    });

    it("takes nothing from another site the click opened", async () => {
      onClick = () => {
        page.origin = "https://other.example";
        show(KEY);
      };
      expect(await take()).toMatchObject({
        status: "not_held",
        browser_reads: "paused",
      });
    });

    it("does not give the value to a site the page moved to", async () => {
      const put = host.clipboard.put.bind(host.clipboard);
      vi.spyOn(host.clipboard, "put").mockImplementation(async (secret) => {
        page.origin = "https://other.example";
        return put(secret);
      });
      const result = await take();
      expect(result).toMatchObject({ status: "held", browser_reads: "paused" });
      expect(result.message).toContain("moved to another site");
    });

    it("clicks nothing when a reload would forget the pause", async () => {
      canSave = false;
      expect(await take()).toMatchObject({ status: "not_held" });
      expect(clicks).toBe(0);
      expect(await read()).toBe(DONE);
    });

    it("does not run an MCP capture approved after the browser was paused", async () => {
      const run = vi.fn(async () => DONE);
      duringApproval = async () => {
        duringApproval = undefined;
        await failCapture();
      };
      const result = await execute(
        "secret_capture",
        { name: "other", source: "mcp", server: "chrome", tool: "list_pages" },
        { useMcpTool: (_server, _tool, use) => use(run) },
      );
      expect(result).toMatchObject({ status: "changed_since_approval" });
      expect(run).not.toHaveBeenCalled();
    });

    it("says when a value may already have been seen", async () => {
      page.target = [{ value: KEY, shown: true }];
      expect(await take({ value_uid: "1_2" })).toHaveProperty("exposure");
      expect(clicks).toBe(0);
    });

    it("keeps reads paused when the page still shows the value", async () => {
      canMask = false;
      const result = await take();
      expect(result).toMatchObject({ status: "held", browser_reads: "paused" });
      expect(result.message).toContain("still shows the value");
      decision = "reject";
      expect(JSON.stringify(await read())).toContain("browser_reads_paused");
    });

    it("keeps reads paused after a failure until the user confirms", async () => {
      await failCapture();
      const run = vi.fn(async () => DONE);
      decision = "reject";
      expect(JSON.stringify(await read({ run }))).toContain(
        "browser_reads_paused",
      );
      // Another capture or a fill would use the page too.
      expect(await take()).toMatchObject({ status: "browser_reads_paused" });
      expect(run).not.toHaveBeenCalled();
      expect(approvals[0]!.detail).toContain(`Page: ${PAGE_URL}`);
      expect(approvals[0]!.choices.map((choice) => choice.label)).toEqual([
        "Page Is Clear",
        "Keep Paused",
      ]);

      decision = "accept";
      expect(await read({ run })).toBe(DONE);
      approvals = [];
      await read({ run });
      expect(approvals).toHaveLength(0);
    });

    it("asks once for parallel calls and never from a background agent", async () => {
      await failCapture();
      expect(JSON.stringify(await read({ isBackground: true }))).toContain(
        "browser_reads_paused",
      );
      expect(approvals).toHaveLength(0);
      expect(await Promise.all([read(), read()])).toEqual([DONE, DONE]);
      expect(approvals).toHaveLength(1);
    });

    it("stays paused after a reload", async () => {
      await failCapture();
      reload();
      decision = "reject";
      expect(JSON.stringify(await read())).toContain("browser_reads_paused");
    });

    it("waits for running reads and refuses new ones while it captures", async () => {
      let finish!: () => void;
      const running = read({
        run: () =>
          new Promise((resolve) => {
            finish = () => resolve(DONE);
          }),
      });
      await vi.waitFor(() => expect(finish).toBeDefined());
      const capturing = take();
      await vi.waitFor(() => expect(paused).toEqual(["chrome"]));
      expect(JSON.stringify(await read())).toContain("Try again in a moment");
      expect(clicks).toBe(0);
      finish();
      await running;
      expect(await capturing).toMatchObject({ status: "held" });
      expect(clicks).toBe(1);
    });
  });

  it("can use a held parent key to create another", async () => {
    await capture("parent");
    await execute("secret_capture", {
      name: "child",
      source: "command",
      command: 'printf "child-of-%s" "$PARENT"',
      secrets: [{ name: "parent", as: "env", env_name: "PARENT" }],
    });
    expect((await host.clipboard.read("child"))?.value).toBe(
      `child-of-${VALUE}`,
    );
  });

  it("asks before losing a value that was never sent, but not afterwards", async () => {
    await capture();
    decision = "reject";
    const discard = { action: "discard", names: ["key"] };
    expect(await execute("secret_list", discard)).toMatchObject({
      status: "rejected_by_user",
    });
    expect(
      await execute("secret_capture", {
        name: "key",
        source: "generate",
        replace: true,
      }),
    ).toMatchObject({ status: "rejected_by_user" });
    decision = "accept";
    await sendTo("cat > received");
    approvals = [];
    expect(await execute("secret_list", discard)).toMatchObject({
      status: "discarded",
    });
    expect(approvals).toHaveLength(0);
    expect(await execute("secret_list", {})).toEqual({ secrets: [] });
  });

  it("stores nothing when the private input is dismissed", async () => {
    prompt.mockResolvedValueOnce(undefined);
    expect(await capture()).toMatchObject({ status: "cancelled_by_user" });
    expect(await host.clipboard.list()).toEqual([]);
  });

  it("is unavailable to background agents and when turned off", async () => {
    await capture();
    const background = await sendTo("cat > received", { isBackground: true });
    expect(JSON.stringify(background)).toContain("Background agents");
    enabled = false;
    expect(JSON.stringify(await sendTo("cat > received"))).toContain(
      "turned off",
    );
    await expect(received()).rejects.toThrow("ENOENT");
  });
});
