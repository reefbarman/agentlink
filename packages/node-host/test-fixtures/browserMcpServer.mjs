import { appendFileSync } from "node:fs";

import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { JSDOM } from "jsdom";
import * as z from "zod";

// Stands in for Chrome DevTools MCP in the secret tool tests, with the same
// tool names, arguments and reply format but a jsdom page instead of Chrome.
// A "picture" is the text a real one would show. FIXTURE_PICTURES names a file
// that records each one, and each write to the system clipboard.

const PAGE_ID = 2;
let window;
/** Style objects given -webkit-text-security, which jsdom does not support. */
let covered;
const uids = new Map();

async function open(url) {
  const html = await (await fetch(url)).text();
  covered = new WeakSet();
  const coveredStyles = covered;
  ({ window } = new JSDOM(html, {
    url,
    runScripts: "dangerously",
    beforeParse(page) {
      const { setProperty } = page.CSSStyleDeclaration.prototype;
      page.CSSStyleDeclaration.prototype.setProperty = function (
        name,
        ...rest
      ) {
        if (name === "-webkit-text-security") coveredStyles.add(this);
        else setProperty.call(this, name, ...rest);
      };
      page.navigator.clipboard = {
        writeText: async (text) =>
          appendFileSync(process.env.FIXTURE_PICTURES, `clipboard ${text}\n`),
      };
      page.Element.prototype.checkVisibility = function () {
        return !this.closest("[hidden]");
      };
      page.getComputedStyle = (element) => ({
        webkitTextSecurity: coveredStyles.has(element.style) ? "disc" : "none",
      });
    },
  }));
}

const isHidden = (field) =>
  field.type === "password" || covered.has(field.style);
const display = (field) =>
  isHidden(field) ? "•".repeat(field.value.length) : field.value;
const controls = () => [...window.document.querySelectorAll("input, button")];
const codes = () =>
  [...window.document.querySelectorAll("code")].map((code) => code.textContent);

function uidOf(element) {
  for (const [uid, known] of uids) if (known === element) return uid;
  const uid = `1_${uids.size + 1}`;
  uids.set(uid, element);
  return uid;
}

function find(uid) {
  const element = uids.get(uid);
  if (!element) throw new Error(`Element uid "${uid}" not found on page 2.`);
  if (!element.isConnected || element.ownerDocument !== window.document) {
    throw new Error(`Element with uid ${uid} no longer exists on the page.`);
  }
  return element;
}

function snapshot() {
  const lines = [`uid=1_0 RootWebArea url="${window.location.href}"`];
  for (const element of controls()) {
    if (element.tagName === "BUTTON") {
      lines.push(`  uid=${uidOf(element)} button "${element.textContent}"`);
      continue;
    }
    const label = element.labels[0].textContent.trim();
    const value =
      element.type === "password" ? display(element) : element.value;
    lines.push(
      `  uid=${uidOf(element)} textbox "${label}"${value ? ` value="${value}"` : ""}`,
      ...(value ? [`    uid=2_0 "${display(element)}"`] : []),
    );
  }
  lines.push(...codes().map((code) => `  uid=3_0 "${code}"`));
  return `## Latest page snapshot\n${lines.join("\n")}\n`;
}

serveStdio(() => {
  const server = new McpServer({ name: "browser-fixture", version: "1.0.0" });
  const text = (value) => ({ content: [{ type: "text", text: value }] });
  const tool = (name, shape, run) =>
    server.registerTool(
      name,
      { description: name, inputSchema: z.object(shape) },
      run,
    );
  const pageId = z.literal(PAGE_ID);

  tool("new_page", { url: z.string() }, async ({ url }) => {
    await open(url);
    return text(`## Pages\n1: about:blank\n2: Fixture (${url}) [selected]`);
  });
  tool("take_snapshot", { pageId, verbose: z.boolean().optional() }, async () =>
    text(snapshot()),
  );
  tool(
    "evaluate_script",
    {
      pageId,
      function: z.string(),
      args: z.array(z.string()).optional(),
      waitForStableDom: z.boolean().optional(),
    },
    async ({ function: source, args = [] }) => {
      const result = await window.eval(`(${source})`)(...args.map(find));
      return text(
        `Script ran on page and returned:\n\`\`\`json\n${JSON.stringify(result)}\n\`\`\``,
      );
    },
  );
  tool(
    "fill",
    { pageId, uid: z.string(), value: z.string() },
    async ({ uid, value }) => {
      const field = find(uid);
      field.value =
        field.maxLength >= 0 ? value.slice(0, field.maxLength) : value;
      field.dispatchEvent(new window.Event("input", { bubbles: true }));
      return text("Successfully filled out the element");
    },
  );
  tool("click", { pageId, uid: z.string() }, async ({ uid }) => {
    find(uid).click();
    return text("Successfully clicked on the element");
  });
  tool("take_screenshot", { pageId }, async () => {
    const out = window.document.getElementById("out");
    const picture = [
      !out || out.hidden ? "" : out.textContent,
      ...codes(),
      ...controls().map((element) =>
        element.tagName === "BUTTON" ? element.textContent : display(element),
      ),
    ].join(" ");
    appendFileSync(process.env.FIXTURE_PICTURES, `${picture}\n`);
    return {
      content: [
        { type: "text", text: "Took a screenshot." },
        {
          type: "image",
          data: Buffer.from(picture).toString("base64"),
          mimeType: "image/png",
        },
      ],
    };
  });
  return server;
});
