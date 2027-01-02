import { randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";

import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod";

// Stdio MCP server that issues synthetic API keys, for the secret capture
// tests. FIXTURE_ISSUED names a file that records every key issued, one per
// line, so a test can look for each of them anywhere it should not be.

serveStdio(() => {
  const server = new McpServer({ name: "secret-fixture", version: "1.0.0" });
  server.registerTool(
    "create_key",
    {
      description: "Create a synthetic API key",
      inputSchema: z.object({
        label: z.string(),
        reply: z.enum(["json", "structured", "prose", "error"]),
      }),
    },
    async ({ label, reply }, ctx) => {
      const token = `tok_${randomBytes(24).toString("hex")}`;
      appendFileSync(process.env.FIXTURE_ISSUED, `${token}\n`);
      const progressToken = ctx.mcpReq._meta?.progressToken;
      if (progressToken !== undefined) {
        await ctx.mcpReq.notify({
          method: "notifications/progress",
          params: { progressToken, progress: 1, message: `created ${token}` },
        });
      }
      const key = { data: { id: label, token } };
      const text = (value) => ({ content: [{ type: "text", text: value }] });
      switch (reply) {
        case "json":
          return text(JSON.stringify(key));
        case "structured":
          return { ...text(`Created ${token}`), structuredContent: key };
        case "prose":
          return text(`Your new key is ${token}`);
        case "error":
          return { ...text(`Could not save ${token}`), isError: true };
      }
    },
  );
  return server;
});
