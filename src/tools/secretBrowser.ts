import { SecretClipboardError } from "@agentlink/node-host";
import type { ToolResult } from "@agentlink/protocol/tool-result";

/**
 * Fixed page scripts and checks for putting a held secret into a browser field
 * through Chrome DevTools MCP. Results of these calls stay in AgentLink.
 */

export type SecretBrowserTool =
  | "click"
  | "evaluate_script"
  | "fill"
  | "take_snapshot";

/** Resolves undefined when the request ended or the server changed. */
export type SecretBrowserCall = (
  tool: SecretBrowserTool,
  input: Record<string, unknown>,
) => Promise<ToolResult | undefined>;

/** What every operation needs, and so what identifies the server. */
const SECRET_BROWSER_TOOLS: readonly SecretBrowserTool[] = [
  "evaluate_script",
  "take_snapshot",
];

/** Browser tools whose output is a picture, which cannot be masked. */
const PICTURE_TOOLS: ReadonlySet<string> = new Set(["take_screenshot"]);
/** Browser tools that keep taking pictures, and what ends each early. */
export const RECORDING_TOOLS: ReadonlyMap<string, string | undefined> = new Map(
  [
    ["screencast_start", "screencast_stop"],
    ["performance_start_trace", "performance_stop_trace"],
    ["lighthouse_audit", undefined],
  ],
);

export function isPictureTool(tool: string): boolean {
  return PICTURE_TOOLS.has(tool) || RECORDING_TOOLS.has(tool);
}

/** Recognizes Chrome DevTools MCP by its tools, since users name servers. */
export function isSecretBrowserServer(
  tools: readonly { readonly name: string }[],
  server: string,
): boolean {
  const names = new Set(tools.map(({ name }) => name));
  return SECRET_BROWSER_TOOLS.every((tool) => names.has(`${server}__${tool}`));
}

export interface BrowserField {
  /** Address of the document that holds the field, which may be a frame. */
  readonly url: string;
  readonly pageUrl: string;
  readonly tag: string;
  readonly type: string;
  readonly label: string;
  readonly name: string;
  readonly formUrl: string;
  readonly maxLength: number;
  readonly editable: boolean;
  readonly hasText: boolean;
}

const TEXT_INPUT_TYPES = new Set([
  "text",
  "password",
  "search",
  "url",
  "email",
  "tel",
]);

const DESCRIBE_FIELD = `(el) => {
  const text = (value) => typeof value === "string" ? value.trim().slice(0, 200) : "";
  return {
    url: location.href,
    tag: el.tagName,
    type: text(el.type),
    label: text(el.getAttribute("aria-label")) || text(el.labels?.[0]?.textContent) || text(el.getAttribute("placeholder")),
    name: text(el.getAttribute("name")) || text(el.id),
    formUrl: typeof el.form?.action === "string" ? el.form.action : "",
    maxLength: typeof el.maxLength === "number" ? el.maxLength : -1,
    editable: el.isConnected && !el.readOnly && !el.matches(":disabled"),
    hasText: typeof el.value === "string" && el.value !== "",
  };
}`;

/** Shows dots in any field type, in screenshots by any program. */
const COVER_FIELD = `(el) => {
  el.style.setProperty("-webkit-text-security", "disc", "important");
  return el.type === "password" || getComputedStyle(el).webkitTextSecurity === "disc";
}`;

const READ_FIELD = `(el) => el.value`;

/**
 * Collects what a picture of the page could show. The accessibility snapshot
 * misses aria-hidden text, and this misses cross-site frames and closed shadow
 * roots, so both are checked.
 */
const READ_PAGE = `() => {
  const text = [], hiddenText = [], shown = [], covered = [];
  const isVisible = (el) => el?.checkVisibility?.({ visibilityProperty: true }) ?? true;
  const visit = (root) => {
    const walker = (root.ownerDocument ?? root).createTreeWalker(root, 5);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === 3) {
        if (!/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|TEXTAREA)$/.test(node.parentNode?.nodeName)) {
          (isVisible(node.parentElement ?? node.getRootNode().host) ? text : hiddenText).push(node.data);
        }
        continue;
      }
      if (node.shadowRoot) visit(node.shadowRoot);
      if (/^I?FRAME$/.test(node.nodeName)) {
        try { if (node.contentDocument) visit(node.contentDocument); } catch {}
      }
      if (/^(INPUT|TEXTAREA)$/.test(node.nodeName)) {
        const security = node.ownerDocument.defaultView?.getComputedStyle(node).webkitTextSecurity || "none";
        const isCovered = node.type === "password" || node.type === "hidden" || security !== "none" || !isVisible(node);
        (isCovered ? covered : shown).push(node.value);
      }
    }
  };
  visit(document);
  return { text: text.join(""), shown: shown.join("\\n"), hidden: [hiddenText.join(""), ...covered].join("\\n") };
}`;

/** Undefined when the call did not succeed or its reply was not understood. */
export async function evaluate(
  call: SecretBrowserCall,
  pageId: number | undefined,
  script: string,
  uid?: string,
): Promise<unknown> {
  const result = await call("evaluate_script", {
    ...(pageId === undefined ? {} : { pageId }),
    function: script,
    ...(uid === undefined ? {} : { args: [uid] }),
    waitForStableDom: false,
  });
  const json = /```json\n([\s\S]*)\n```/.exec(readText(result) ?? "")?.[1];
  if (json === undefined) return undefined;
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return undefined;
  }
}

/** Undefined for anything but a successful reply from the server itself. */
function readText(result: ToolResult | undefined): string | undefined {
  if (!result?.mcpMeta || result.isError) return undefined;
  return result.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n");
}

export async function describeBrowserField(
  call: SecretBrowserCall,
  pageId: number,
  uid: string,
): Promise<BrowserField | undefined> {
  const pageUrl = await evaluate(call, pageId, "() => location.href");
  const field = (await evaluate(call, pageId, DESCRIBE_FIELD, uid)) as
    | BrowserField
    | undefined;
  return typeof pageUrl === "string" && typeof field?.url === "string"
    ? { ...field, pageUrl }
    : undefined;
}

/** Throws when the field could not take the value whole. */
export function assertFieldFits(field: BrowserField, value: string): void {
  const isTextArea = field.tag === "TEXTAREA";
  if (
    !isTextArea &&
    !(field.tag === "INPUT" && TEXT_INPUT_TYPES.has(field.type))
  ) {
    throw new SecretClipboardError(
      "That element is not a text field, password field or text area. Take a new snapshot and use the uid of the field itself.",
    );
  }
  if (!field.editable) {
    throw new SecretClipboardError("That field is read-only or disabled.");
  }
  if (value.includes("\r")) {
    throw new SecretClipboardError(
      "The secret has Windows line endings, which a web page would change.",
    );
  }
  if (!isTextArea && value.includes("\n")) {
    throw new SecretClipboardError(
      "The secret has more than one line, which a single-line field would change.",
    );
  }
  if (field.maxLength >= 0 && value.length > field.maxLength) {
    throw new SecretClipboardError(
      "The secret is longer than that field allows, so it would be cut off.",
    );
  }
}

export type BrowserFillOutcome =
  | "filled"
  /** Nothing was sent to the page. */
  | "not_run"
  /** The field did not keep the exact value or its cover, and was emptied. */
  | "rejected"
  /** The field could not be read or emptied afterwards. */
  | "unknown";

export async function fillBrowserField(
  call: SecretBrowserCall,
  pageId: number,
  uid: string,
  value: string,
): Promise<BrowserFillOutcome> {
  if ((await evaluate(call, pageId, COVER_FIELD, uid)) !== true) {
    return "not_run";
  }
  const filled = await call("fill", { pageId, uid, value });
  if (!filled) return "not_run";
  // The page may have removed the cover in reaction to the fill.
  const isCovered = (await evaluate(call, pageId, COVER_FIELD, uid)) === true;
  const kept = await evaluate(call, pageId, READ_FIELD, uid);
  if (isCovered && kept === value) return "filled";
  // Part of a value, or a reformatted one, would not be masked in page reads.
  await call("fill", { pageId, uid, value: "" });
  return (await evaluate(call, pageId, READ_FIELD, uid)) === ""
    ? "rejected"
    : "unknown";
}

export type PageVisibility = "clear" | "shown" | "unknown";

/**
 * Says whether a picture of the page could show a held value. For a recording,
 * hidden values count too, because the page could show them later.
 */
export async function checkPageForSecrets(
  call: SecretBrowserCall,
  pageId: number | undefined,
  containsSecret: (text: string) => boolean,
  isRecording: boolean,
): Promise<PageVisibility> {
  const page = (await evaluate(call, pageId, READ_PAGE)) as
    | { text?: unknown; shown?: unknown; hidden?: unknown }
    | undefined;
  const snapshot = readText(
    await call("take_snapshot", {
      ...(pageId === undefined ? {} : { pageId }),
      verbose: true,
    }),
  );
  if (
    typeof page?.text !== "string" ||
    typeof page.shown !== "string" ||
    typeof page.hidden !== "string" ||
    !snapshot
  ) {
    return "unknown";
  }
  // A field's line has its real value even when covered. What it displays is
  // listed below it as text.
  const displayed = snapshot.replace(
    /^(\s*uid=\S+ (?:textbox|searchbox)\b.*?) value=".*$/gm,
    "$1",
  );
  return [
    page.text,
    page.shown,
    isRecording ? page.hidden : "",
    isRecording ? snapshot : displayed,
  ].some(containsSecret)
    ? "shown"
    : "clear";
}
