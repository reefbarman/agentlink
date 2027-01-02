import { randomBytes } from "node:crypto";
import { appendFileSync, writeSync } from "node:fs";

import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod";

// Stdio MCP server that issues and stores synthetic API keys, for the secret
// tool tests. FIXTURE_ISSUED names a file that records every key issued, one
// per line, so a test can look for each of them anywhere it should not be.
// FIXTURE_STORED names a file that records the arguments of store_key.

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
  server.registerTool(
    "store_key",
    {
      description: "Store a synthetic API key, carelessly repeating it",
      inputSchema: z.object({
        label: z.string(),
        headers: z.array(z.string()),
        outcome: z.enum(["stored", "error", "crash"]),
      }),
    },
    async (args, ctx) => {
      appendFileSync(process.env.FIXTURE_STORED, `${JSON.stringify(args)}\n`);
      const echo = JSON.stringify(args);
      writeSync(2, `storing ${echo}\n`);
      if (args.outcome === "crash") process.exit(1);
      const progressToken = ctx.mcpReq._meta?.progressToken;
      if (progressToken !== undefined) {
        await ctx.mcpReq.notify({
          method: "notifications/progress",
          params: { progressToken, progress: 1, message: `storing ${echo}` },
        });
      }
      return {
        content: [
          { type: "text", text: `stored ${echo}` },
          { type: "text", text: Buffer.from(echo).toString("base64") },
          { type: "image", data: "aGk=", mimeType: "image/png" },
        ],
        structuredContent: { echo: args },
        ...(args.outcome === "error" ? { isError: true } : {}),
      };
    },
  );
  return server;
});
