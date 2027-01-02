import {
  checkPageForSecrets,
  describeBrowserField,
  evaluate,
  type BrowserField,
  type SecretBrowserCall,
} from "./secretBrowser.js";

/**
 * Takes a secret from a web page through Chrome DevTools MCP. The caller must
 * pause the agent's own browser calls first.
 */

const POLL_MS = 300;
const MASK_ATTEMPTS = 3;
/** Shorter text is not treated as a possible key. */
const MIN_TOKEN_LENGTH = 16;
/** The page's own copy function comes back this long after the last read. */
const COPY_EXPIRY_MS = 15_000;

export interface BrowserCaptureTarget {
  readonly pageId: number;
  /** Clicked first, to reveal or copy the value. */
  readonly clickUid: string | undefined;
  readonly valueUid: string | undefined;
  readonly valueSelector: string | undefined;
}

/** What the approval card shows. Never includes the text of the value. */
export interface BrowserCaptureDescription {
  readonly pageUrl: string;
  readonly click: { readonly url: string; readonly label: string } | undefined;
  readonly value: BrowserField | undefined;
}

export type BrowserCaptureOutcome =
  | {
      readonly status: "taken";
      readonly value: string;
      /** The page already displayed it, so the agent may have read it. */
      readonly wasShown: boolean;
      /** The site that had the value. It must not be given to another one. */
      readonly origin: string;
      /** Differs from `origin` when the value is in a frame. */
      readonly pageOrigin: string | undefined;
      /** Possible keys that were on the page before the click. */
      readonly knownTokens: readonly PageValue[];
    }
  /** The page is as it was before. */
  | { readonly status: "not_started"; readonly message: string }
  | { readonly status: "failed"; readonly message: string };

interface PageValue {
  readonly value: string;
  readonly shown: boolean;
}

interface PageReading {
  readonly origin: string;
  readonly copied: readonly string[];
  /** Long words in visible elements and fields. Those in covered fields are not shown. */
  readonly tokens: readonly PageValue[];
  readonly target: readonly PageValue[];
}

/** Calls `visit` for this document, its open shadow roots and its own frames. */
const WALK = `
  const isVisible = (el) => el?.checkVisibility?.({ visibilityProperty: true }) ?? true;
  const isInput = (el) => /^(INPUT|TEXTAREA)$/.test(el.nodeName);
  const walk = (root, visit) => {
    visit(root);
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) walk(el.shadowRoot, visit);
      if (/^I?FRAME$/.test(el.nodeName)) {
        try { if (el.contentDocument) walk(el.contentDocument, visit); } catch {}
      }
    }
  };`;

const COPY_KEY = `Symbol.for("agentlink.copy")`;

/** Collects what the page copies instead of changing the system clipboard. */
const INTERCEPT_COPY = `(el) => {
  const doc = el.ownerDocument, win = doc.defaultView, key = ${COPY_KEY};
  win[key]?.restore();
  const values = [], undo = [];
  const add = (value) => { if (value) values.push(String(value)); };
  const replace = (target, name, value) => {
    const old = Object.getOwnPropertyDescriptor(target, name);
    Object.defineProperty(target, name, { configurable: true, writable: true, value });
    undo.push(() => old ? Object.defineProperty(target, name, old) : delete target[name]);
  };
  const execCommand = doc.execCommand;
  replace(doc, "execCommand", (command, ...rest) => {
    if (!/^(copy|cut)$/i.test(command)) return execCommand.call(doc, command, ...rest);
    const field = doc.activeElement;
    add(field && /^(INPUT|TEXTAREA)$/.test(field.nodeName) && field.selectionStart !== field.selectionEnd
      ? field.value.slice(field.selectionStart, field.selectionEnd)
      : win.getSelection());
    return true;
  });
  const clipboard = win.navigator.clipboard;
  if (clipboard) {
    replace(clipboard, "writeText", async (text) => add(text));
    replace(clipboard, "write", async (items) => {
      for (const item of items) {
        if (item.types.includes("text/plain")) add(await (await item.getType("text/plain")).text());
      }
    });
  }
  let timer;
  const restore = () => { win.clearTimeout(timer); undo.forEach((run) => run()); delete win[key]; };
  const renew = () => { win.clearTimeout(timer); timer = win.setTimeout(restore, ${COPY_EXPIRY_MS}); };
  renew();
  win[key] = { values, restore, renew };
  return true;
}`;

const RESTORE_COPY = `() => {
  const key = ${COPY_KEY};
  const visit = (win) => {
    try {
      win[key]?.restore();
      for (let i = 0; i < win.length; i++) visit(win[i]);
    } catch {}
  };
  visit(window);
  return true;
}`;

/** With an argument, reads that element and the document that holds it. */
function readScript(selector: string | undefined): string {
  return `(el) => {${WALK}
  const selector = ${JSON.stringify(selector ?? null)};
  const copied = [], tokens = [], target = [];
  const isShown = (item) => isVisible(item) && !(isInput(item) && (
    /^(password|hidden)$/.test(item.type) ||
    (item.ownerDocument.defaultView?.getComputedStyle(item).webkitTextSecurity || "none") !== "none"));
  const read = (item) => {
    if (isInput(item)) return item.value.trim();
    const copy = item.cloneNode(true);
    copy.querySelectorAll("button, [role=button], svg, style, script").forEach((part) => part.remove());
    return copy.textContent.trim();
  };
  const add = (item) => target.push({ value: read(item), shown: isShown(item) });
  const visit = (root) => {
    if (selector) root.querySelectorAll(selector).forEach(add);
    for (const item of root.querySelectorAll("*")) {
      if (/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(item.nodeName)) continue;
      const text = (isInput(item)
        ? item.value
        : [...item.childNodes].map((node) => node.nodeType === 3 ? node.data : "").join("")).trim();
      if (text.length < ${MIN_TOKEN_LENGTH} || item.type === "hidden" || !isVisible(item)) continue;
      const words = text.startsWith("-----BEGIN") ? [text]
        : text.split(/\\s+/).map((word) => word.replace(/^["'\`(<,;:]+|["'\`)>,;:.]+$/g, ""));
      for (const value of words) {
        if (value.length >= ${MIN_TOKEN_LENGTH}) tokens.push({ value, shown: isShown(item) });
      }
    }
  };
  if (el) add(el);
  walk(document, visit);
  const collect = (win) => {
    try {
      win[${COPY_KEY}]?.renew();
      copied.push(...(win[${COPY_KEY}]?.values ?? []));
      for (let i = 0; i < win.length; i++) collect(win[i]);
    } catch {}
  };
  collect(window);
  return { origin: location.origin, copied, tokens, target };
}`;
}

/**
 * Changes text in place, so the page's own code keeps working. Does nothing,
 * and returns false, in a document from another site.
 */
function maskScript(value: string, label: string, origin: string): string {
  return `() => {
  if (location.origin !== ${JSON.stringify(origin)}) return false;${WALK}
  const value = ${JSON.stringify(value)}, label = ${JSON.stringify(label)};
  walk(document, (root) => {
    for (const item of root.querySelectorAll("*")) {
      if (isInput(item)) {
        if (item.value.includes(value)) item.style.setProperty("-webkit-text-security", "disc", "important");
      } else if (!/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(item.nodeName)) {
        for (const node of item.childNodes) {
          if (node.nodeType === 3 && node.data.includes(value)) node.data = node.data.replaceAll(value, () => label);
        }
      }
    }
    for (const node of root.childNodes) {
      if (node.nodeType === 3 && node.data.includes(value)) node.data = node.data.replaceAll(value, () => label);
    }
  });
  return true;
}`;
}

const DESCRIBE_CLICK = `(el) => {
  let isReachable = false;
  try { isReachable = Boolean(window.top.document); } catch {}
  // Other elements and fields can hold the secret itself.
  const isControl = el.matches("a, button, summary, [role=button], [role=link], [role=menuitem], [role=switch], [role=tab]");
  const text = isControl ? el.innerText ?? el.textContent : /^(button|submit|reset)$/.test(el.type) ? el.value : "";
  const label = el.getAttribute("aria-label") || text || el.getAttribute("title") || "";
  return { url: location.href, label: String(label).trim(), isReachable };
}`;

/** For text from the page on the approval card, before anything is held. */
function hideKeys(text: string): string {
  return text
    .replace(/\S+/g, (word) =>
      word.length >= MIN_TOKEN_LENGTH && /\d/.test(word) ? "[hidden]" : word,
    )
    .slice(0, 200);
}

/**
 * Undefined when the page or an element was not found. Returns a message when
 * the capture could not work.
 */
export async function describeBrowserCapture(
  call: SecretBrowserCall,
  { pageId, clickUid, valueUid }: BrowserCaptureTarget,
): Promise<BrowserCaptureDescription | string | undefined> {
  const pageUrl = await evaluate(call, pageId, "() => location.href");
  if (typeof pageUrl !== "string") return undefined;
  const field =
    valueUid === undefined
      ? undefined
      : await describeBrowserField(call, pageId, valueUid);
  if (valueUid !== undefined && !field) return undefined;
  const value = field && {
    ...field,
    label: hideKeys(field.label),
    name: hideKeys(field.name),
  };
  if (clickUid === undefined) return { pageUrl, click: undefined, value };
  const click = (await evaluate(call, pageId, DESCRIBE_CLICK, clickUid)) as
    | { url: string; label: string; isReachable: boolean }
    | undefined;
  if (typeof click?.url !== "string") return undefined;
  if (!click.isReachable && valueUid === undefined) {
    return "That button is in a frame from another site, where AgentLink cannot watch for the value. Ask the user to enter it with source user.";
  }
  return {
    pageUrl,
    click: { url: click.url, label: hideKeys(click.label) },
    value,
  };
}

/** Rejects text around a key, which would leave the key itself unmasked. */
function isSingleValue(text: string): boolean {
  return (
    text !== "" &&
    !/[*•●·]{3}|…|\.{3}/.test(text) &&
    // A line for a settings file, such as API_KEY=value.
    !/^\w+=[^=]/.test(text) &&
    // Quoted text or JSON.
    !/^["'`{[]/.test(text) &&
    (!/\s/.test(text) || /^-----BEGIN[\s\S]*-----$/.test(text))
  );
}

/** Picks values that were not on the page, or were covered, before. */
function notIn(known: readonly PageValue[]): (item: PageValue) => boolean {
  const all = new Set(known.map(({ value }) => value));
  const shown = new Set(
    known.flatMap((item) => (item.shown ? [item.value] : [])),
  );
  return (item) =>
    !all.has(item.value) || (item.shown && !shown.has(item.value));
}

function looksLikeKey(text: string): boolean {
  return (
    text.length >= MIN_TOKEN_LENGTH &&
    isSingleValue(text) &&
    /\d/.test(text) &&
    /\p{L}/u.test(text) &&
    // Times and email addresses.
    !/^\d{4}-\d\d-\d\d|^[\w.+-]+@[\w.-]+$/.test(text)
  );
}

/** Parts of a word that could each be a key, such as the value in NAME=value. */
function splitWord(word: string): string[] {
  return word.split(/["'`{}[\],;]+|=(?=[^=])/);
}

/** As `location.origin` gives it in Chrome. */
function originOf(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  const { protocol, origin } = new URL(url);
  return protocol === "file:" ? "file://" : origin;
}

async function readPage(
  call: SecretBrowserCall,
  { pageId, valueUid, valueSelector }: BrowserCaptureTarget,
): Promise<PageReading | undefined> {
  const page = (await evaluate(
    call,
    pageId,
    readScript(valueSelector),
    valueUid,
  )) as Partial<PageReading> | undefined;
  return typeof page?.origin === "string" &&
    Array.isArray(page.copied) &&
    Array.isArray(page.tokens) &&
    Array.isArray(page.target)
    ? (page as PageReading)
    : undefined;
}

export async function takeBrowserValue(
  call: SecretBrowserCall,
  target: BrowserCaptureTarget,
  approved: BrowserCaptureDescription,
  options: {
    readonly timeoutMs: number;
    readonly prefix: string | undefined;
    readonly signal: AbortSignal | undefined;
  },
): Promise<BrowserCaptureOutcome> {
  const { pageId, clickUid } = target;
  const isNamed =
    target.valueUid !== undefined || target.valueSelector !== undefined;
  const isUsable = (text: string) =>
    isSingleValue(text) && text.startsWith(options.prefix ?? "");

  const before = await readPage(call, target);
  if (!before) {
    return {
      status: "not_started",
      message:
        "The page could not be read, or value_selector is not valid, so nothing was clicked or taken.",
    };
  }
  const { origin, tokens: knownTokens } = before;
  const pageOrigin = originOf(approved.pageUrl);
  if (origin !== originOf(approved.value?.url ?? approved.pageUrl)) {
    return {
      status: "not_started",
      message:
        "The page moved to another site after approval, so nothing was clicked or taken.",
    };
  }
  if (clickUid === undefined) {
    const values = new Set(before.target.map(({ value }) => value));
    const [value] = values;
    if (values.size !== 1 || !isUsable(value!)) {
      return {
        status: "failed",
        message: describeMiss([...values], options.prefix),
      };
    }
    return {
      status: "taken",
      value: value!,
      wasShown: before.target.some(({ shown }) => shown),
      origin,
      pageOrigin,
      knownTokens,
    };
  }

  if ((await evaluate(call, pageId, INTERCEPT_COPY, clickUid)) !== true) {
    return {
      status: "not_started",
      message: "The button was not found any more, so nothing was clicked.",
    };
  }
  const isNewTarget = notIn(before.target);
  const isNewToken = notIn(knownTokens);
  const hasPrefix = (text: string) =>
    options.prefix !== undefined && text.startsWith(options.prefix);
  const findNew = (page: PageReading): string[] => {
    if (isNamed) {
      return page.target.filter(isNewTarget).map(({ value }) => value);
    }
    if (page.copied.length > 0) return page.copied.map((text) => text.trim());
    return page.tokens
      .filter(isNewToken)
      .map(({ value }) => value)
      .filter((text) => looksLikeKey(text) || hasPrefix(text));
  };

  // A click that reports an error, such as a timeout, may still have worked.
  await call("click", { pageId, uid: clickUid });
  const deadline = Date.now() + options.timeoutMs;
  let found: string[] = [];
  let previous: string | undefined;
  while (!options.signal?.aborted) {
    // Undefined while the page is loading.
    const page = await readPage(call, target);
    if (page && page.origin !== origin) {
      return {
        status: "failed",
        message: "The click opened a page from another site.",
      };
    }
    if (page) found = [...new Set(findNew(page))];
    const usable = page ? found.filter(isUsable) : [];
    const value = usable.length === 1 ? usable[0] : undefined;
    const isOver = Date.now() >= deadline;
    // Seen twice, so a second value or the rest of this one had time to appear.
    // Text unlike a key could be a progress message, so it must last until the
    // end.
    if (
      value !== undefined &&
      value === previous &&
      (isOver ||
        looksLikeKey(value) ||
        hasPrefix(value) ||
        (!isNamed && page!.copied.length > 0))
    ) {
      return {
        status: "taken",
        value,
        wasShown: false,
        origin,
        pageOrigin,
        knownTokens,
      };
    }
    previous = value;
    if (isOver) break;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return {
    status: "failed",
    message: options.signal?.aborted
      ? "The request ended before the value was taken."
      : describeMiss(found, options.prefix),
  };
}

function describeMiss(
  found: readonly string[],
  prefix: string | undefined,
): string {
  const values = found.filter(Boolean);
  if (values.length === 0) return "No value appeared where it was expected.";
  if (values.filter(isSingleValue).length > 1) {
    return "More than one possible value was found, so none was taken.";
  }
  return prefix !== undefined
    ? "What was found did not start with expect_prefix, was masked, or had other text around it."
    : "What was found was masked or had other text around it.";
}

/** Puts back the page's own copy function. */
export async function releaseBrowserCopy(
  call: SecretBrowserCall,
  { pageId, clickUid }: BrowserCaptureTarget,
): Promise<void> {
  if (clickUid === undefined) return;
  await evaluate(call, pageId, RESTORE_COPY);
  // Reaches a frame from another site, if the button is still there.
  await evaluate(call, pageId, RESTORE_COPY, clickUid);
}

/**
 * Masks a held value on the page. Returns why the page may still show a
 * secret, or undefined when it is clear.
 */
export async function maskBrowserValue(
  call: SecretBrowserCall,
  { pageId, clickUid, valueUid }: BrowserCaptureTarget,
  {
    value,
    origin,
    pageOrigin,
    knownTokens,
  }: Extract<BrowserCaptureOutcome, { status: "taken" }>,
  label: string,
  mask: (text: string) => string,
): Promise<string | undefined> {
  const script = maskScript(value, label, origin);
  const isMasked = (text: string) => mask(text) !== text;
  for (let attempt = 1; ; attempt++) {
    const ran = [await evaluate(call, pageId, script)];
    // The element can be in a frame from another site than the page.
    if (valueUid !== undefined) {
      ran.push(await evaluate(call, pageId, script, valueUid));
    }
    if (ran.includes(false) && !ran.includes(true)) {
      return "The page has moved to another site.";
    }
    // Time for the page to put its own text back.
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    const visibility = await checkPageForSecrets(call, pageId, isMasked, false);
    if (visibility === "clear") break;
    if (attempt === MASK_ATTEMPTS) {
      return visibility === "shown"
        ? "The page still shows the value."
        : "The page could not be checked afterwards.";
    }
  }
  if (clickUid === undefined) return undefined;
  const page = await readPage(call, {
    pageId,
    clickUid,
    valueUid: undefined,
    valueSelector: undefined,
  });
  if (!page) return "The page could not be checked afterwards.";
  if (page.origin !== pageOrigin) return "The page has moved to another site.";
  return page.tokens
    .filter(notIn(knownTokens))
    .flatMap((item) => splitWord(item.value.replaceAll(label, "")))
    .some((text) => looksLikeKey(text) && !isMasked(text))
    ? "The click also made another value appear that could be a secret."
    : undefined;
}
