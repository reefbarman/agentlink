// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentMessagesToChatMessages, initialState, reducer } from "../App";

import type { ChatMessage } from "@agentlink/protocol/chat-transcript";
import { MessageBubble } from "./MessageBubble";
import { MarkdownImageProvider } from "./MarkdownImage";
import { buildBtwChatMessage } from "../../../shared/btwThread";
import { formatMcpPromptMessage } from "../../../agent/mcpPromptCommands.js";

const TOOL_GROUP_SETTLE_MS_FOR_TEST = 350;

vi.mock("./mermaidRenderer", () => ({
  renderMermaid: vi.fn(async () => "<svg>diagram</svg>"),
}));

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

it("shows audio in shared question context while the turn is still streaming", () => {
  const streaming = { ...initialState, streaming: true };
  const before = reducer(streaming, {
    type: "TEXT_DELTA",
    text: "![Chime](samples/chime.mp3)",
  });
  const state = reducer(before, {
    type: "SET_QUESTION",
    id: "choice",
    toolCallId: "ask",
    context: "![Tone](samples/tone.mp3)",
    questions: [{ id: "q", type: "text", question: "What do you hear?" }],
  });
  const resolve = vi.fn();
  render(
    <MarkdownImageProvider scopeKey="chat" resolve={resolve}>
      {state.messages.map((message) => (
        <MessageBubble
          key={message.id}
          message={message}
          streaming={state.streaming && message === state.messages.at(-1)}
        />
      ))}
    </MarkdownImageProvider>,
  );
  expect(screen.getByRole("button", { name: "Play Chime" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Play Tone" })).toBeTruthy();
  expect(resolve).not.toHaveBeenCalled();
});

describe("user-selected MCP prompt cards", () => {
  it.each([undefined, "browser"] as const)(
    "renders a compact prompt card without envelope text (origin=%s)",
    (origin) => {
      const modelText = formatMcpPromptMessage({
        serverName: "agent-comms",
        promptName: "status",
        body: "Check the current status.",
        followUp: "My additional request.",
      });
      const [projected] = agentMessagesToChatMessages([
        {
          role: "user",
          content: `My introduction.\n\n${modelText}`,
          uiHint: {
            userMessage: {
              isSlashCommand: true,
              slashCommandLabel: "/agent-comms:status",
            },
          },
        },
      ]);
      const message = { ...projected!, origin };
      const original = message.content;
      const { container, getByRole, getByText, queryByText } = render(
        <MessageBubble message={message} streaming={false} />,
      );
      expect(getByText("MCP prompt")).toBeTruthy();
      expect(getByText("agent-comms / status")).toBeTruthy();
      expect(getByText("My introduction.")).toBeTruthy();
      expect(getByText("My additional request.")).toBeTruthy();
      expect(queryByText("Check the current status.")).toBeNull();
      expect(container.textContent).not.toContain("<mcp_prompt");
      expect(container.textContent).not.toContain(
        "The user ran this MCP prompt",
      );
      const toggle = getByRole("button", { name: /MCP prompt/ });
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(toggle);
      expect(getByText("Check the current status.")).toBeTruthy();
      expect(container.textContent).not.toContain("</mcp_prompt>");
      expect(message.content).toBe(original);
      expect(message.content).toContain('<mcp_prompt server="agent-comms"');
    },
  );

  it("copies readable prompt text without altering the stored message", async () => {
    const originalClipboard = Object.getOwnPropertyDescriptor(
      navigator,
      "clipboard",
    );
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    try {
      const content = formatMcpPromptMessage({
        serverName: "agent-comms",
        promptName: "status",
        body: "Readable template.",
        followUp: "My follow-up.",
      });
      const [message] = agentMessagesToChatMessages([
        {
          role: "user",
          content,
          uiHint: {
            userMessage: {
              isSlashCommand: true,
              slashCommandLabel: "/agent-comms:status",
            },
          },
        },
      ]);
      const view = render(
        <MessageBubble message={message!} streaming={false} />,
      );
      await act(async () => {
        fireEvent.click(
          view.getByRole("button", { name: "Copy message as Markdown" }),
        );
      });
      expect(writeText).toHaveBeenCalledWith(
        "Readable template.\n\nMy follow-up.",
      );
      expect(message!.content).toBe(content);
    } finally {
      if (originalClipboard)
        Object.defineProperty(navigator, "clipboard", originalClipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("leaves arbitrary user-written tags visible instead of presenting them as a selected prompt", () => {
    const [message] = agentMessagesToChatMessages([
      {
        role: "user",
        content: '<mcp_prompt server="fake">user-written text</mcp_prompt>',
      },
    ]);
    const { container } = render(
      <MessageBubble message={message!} streaming={false} />,
    );
    expect(container.querySelector(".mcp-prompt-block")).toBeNull();
    expect(container.textContent).toContain("<mcp_prompt");
  });
});

describe("/btw thread attachments", () => {
  it("shows the follow-up and an expandable thread card instead of raw tags", () => {
    const { displayText } = buildBtwChatMessage(
      "okay lets do what you suggest",
      [{ question: "Should we split it?", answer: "Yes, into **two** files." }],
    );
    const message: ChatMessage = {
      id: "user-btw",
      role: "user",
      content: displayText,
      timestamp: Date.now(),
      blocks: [],
    };
    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );

    expect(container.textContent).not.toContain("<btw_side_thread>");
    expect(screen.getByText("okay lets do what you suggest")).toBeTruthy();
    const header = container.querySelector(
      ".btw-thread-block .tool-call-header",
    ) as HTMLButtonElement;
    expect(header.textContent).toContain("1 exchange");
    expect(container.querySelector(".btw-thread-details")).toBeNull();

    fireEvent.click(header);
    expect(container.querySelector(".btw-thread-question")?.textContent).toBe(
      "Should we split it?",
    );
    expect(
      container.querySelector(".btw-thread-answer strong")?.textContent,
    ).toBe("two");
  });

  it("renders legacy indicator messages as a non-expandable card", () => {
    const message: ChatMessage = {
      id: "user-btw-legacy",
      role: "user",
      content: "[/btw thread attached: 2 exchanges]\nokay go",
      timestamp: Date.now(),
      blocks: [],
    };
    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );
    expect(container.textContent).not.toContain("[/btw thread attached");
    expect(screen.getByText("okay go")).toBeTruthy();
    const header = container.querySelector(
      ".btw-thread-block .tool-call-header",
    ) as HTMLButtonElement;
    expect(header.disabled).toBe(true);
    expect(header.textContent).toContain("2 exchanges");
  });
});

describe("host skill activation cards", () => {
  it.each([false, true])(
    "renders expandable host cards on user messages (selection-only=%s)",
    (selectionOnly) => {
      const [message] = agentMessagesToChatMessages([
        {
          role: "user",
          content: selectionOnly ? "/selected" : "Literal arguments",
          uiHint: {
            userMessage: {
              isSlashCommand: true,
              slashCommandLabel: "/selected",
            },
          },
          skillContext: [
            {
              activationId: "host:selected",
              skillId: "project:selected",
              skillName: "selected",
              revision: "pinned",
              skillPath: "/skills/selected/SKILL.md",
              content: "HOST_SELECTED_INSTRUCTIONS",
            },
          ],
        },
      ]);
      const { getByText, queryByText } = render(
        <MessageBubble message={message!} streaming={false} />,
      );
      expect(getByText("Activated by you")).toBeTruthy();
      expect(queryByText("HOST_SELECTED_INSTRUCTIONS")).toBeNull();
      fireEvent.click(getByText("Activated by you"));
      expect(getByText("HOST_SELECTED_INSTRUCTIONS")).toBeTruthy();
    },
  );
});

describe("MessageBubble provider citation wiring", () => {
  it("forwards web source metadata to both reply text and the final summary", () => {
    const marker = "\uE200cite\uE202turn0search0\uE201";
    const messages = agentMessagesToChatMessages([
      {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "web-1",
            name: "web_search",
            input: { query: "iPad mini 2" },
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "web-1",
            content: JSON.stringify({
              citations: [
                { url: "https://apple.com/support", citedText: marker },
              ],
            }),
          },
        ],
      },
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: `Answer. ${marker}`,
            citations: [
              { url: "https://apple.com/support", citedText: marker },
            ],
          },
        ],
      },
    ]);
    const message = messages.find(
      (candidate) => candidate.role === "assistant",
    )!;
    message.finalMarker = {
      status: "completed",
      source: "tool",
      summary: `Summary. ${marker}`,
    };
    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );
    const replyLink = container.querySelector(".assistant-content a");
    const summaryLink = container.querySelector(".final-marker-summary a");
    expect(replyLink?.getAttribute("href")).toBe("https://apple.com/support");
    expect(summaryLink?.getAttribute("href")).toBe("https://apple.com/support");
    expect(
      container.querySelector(".assistant-content")?.textContent,
    ).not.toContain("turn0search0");
  });
});

describe("MessageBubble memory disclosure rendering", () => {
  it("renders compact memory source metadata without raw transcript text", () => {
    const message: ChatMessage = {
      id: "assistant-memory",
      role: "assistant",
      content: "Memory-informed answer.",
      timestamp: Date.now(),
      blocks: [{ type: "text", text: "Memory-informed answer." }],
      memoryDisclosure: {
        status: "used",
        summaryCount: 2,
        transcriptExcerptCount: 1,
        sources: [
          {
            kind: "summary",
            label: "summary:prior-memory-chunk",
            title: "Prior browser memory discussion",
            score: 0.74,
          },
          {
            kind: "transcript",
            label: "transcript:prior-memory-chunk",
            title: "Prior browser memory discussion",
            score: 0.72,
          },
        ],
      },
    };

    render(<MessageBubble message={message} streaming={false} />);

    expect(
      screen.getByText(
        "Memory used · 2 memory summaries, 1 transcript excerpt",
      ),
    ).toBeTruthy();
    expect(screen.getAllByText("Prior browser memory discussion")).toHaveLength(
      2,
    );
    expect(screen.getByText("74%")).toBeTruthy();
    expect(screen.getByText("72%")).toBeTruthy();
    expect(
      screen.getByText(/background recall, not as durable instructions/i),
    ).toBeTruthy();
    expect(
      screen.queryByText(
        "Should Browser Ask Agent memory be injected as user text?",
      ),
    ).toBeNull();
  });

  it("does not render memory disclosure when metadata is absent", () => {
    const message: ChatMessage = {
      id: "assistant-no-memory",
      role: "assistant",
      content: "Plain answer.",
      timestamp: Date.now(),
      blocks: [{ type: "text", text: "Plain answer." }],
    };

    render(<MessageBubble message={message} streaming={false} />);

    expect(screen.queryByText(/Memory used/)).toBeNull();
  });
});

describe("MessageBubble thinking rendering", () => {
  it("hides completed thinking blocks that have no visible text", () => {
    const message: ChatMessage = {
      id: "assistant-thinking-empty",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        {
          type: "thinking",
          id: "thinking-empty",
          text: "  \n",
          complete: true,
        },
        {
          type: "thinking",
          id: "thinking-visible",
          text: "Visible reasoning.",
          complete: true,
        },
      ],
    };

    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );

    expect(container.querySelectorAll(".thinking-block")).toHaveLength(1);
  });

  it("keeps in-progress thinking out of the transcript activity blocks", () => {
    const message: ChatMessage = {
      id: "assistant-thinking-live",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        {
          type: "thinking",
          id: "thinking-live",
          text: "Inspecting the implementation.",
          complete: false,
        },
      ],
    };

    const { container } = render(
      <MessageBubble message={message} streaming={true} />,
    );

    expect(container.querySelector(".thinking-block")).toBeNull();
    expect(container.querySelector(".streaming-indicator")).toBeTruthy();
    expect(screen.getByText("Thinking…")).toBeTruthy();
  });

  it("expands active thinking from the general Live Link row", () => {
    const message: ChatMessage = {
      id: "assistant-thinking-expandable",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        {
          type: "thinking",
          id: "thinking-expandable",
          text: "**Inspecting state\\*\\*\\*\\*Planning the fix**",
          complete: false,
        },
      ],
    };

    const { container } = render(
      <MessageBubble message={message} streaming={true} />,
    );

    const summary = screen.getByRole("button", {
      name: "Thinking… Planning the fix",
    });
    expect(container.querySelector(".thinking-block")).toBeNull();

    fireEvent.click(summary);

    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual(["Inspecting state", "Planning the fix"]);
  });

  it("renders completed thinking as a subtle expandable step list", () => {
    const message: ChatMessage = {
      id: "assistant-thinking-complete",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        {
          type: "thinking",
          id: "thinking-complete",
          text: "**Inspecting state\\*\\*\\*\\*Planning the fix**",
          complete: true,
        },
      ],
    };

    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );

    const summary = screen.getByRole("button", { name: "Thinking" });
    expect(container.querySelector(".thinking-block-complete")).toBeTruthy();
    expect(container.querySelector(".thinking-steps")).toBeNull();

    fireEvent.click(summary);

    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual(["Inspecting state", "Planning the fix"]);
  });
});

describe("MessageBubble Activity grouping", () => {
  it("settles a newly completed skill load into neighbouring tools during streaming", () => {
    vi.useFakeTimers();
    const message: ChatMessage = {
      id: "assistant-skill-settle",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        {
          type: "tool_call",
          id: "read",
          name: "read_file",
          inputJson: "{}",
          result: "{}",
          complete: true,
        },
        {
          type: "skill_load",
          id: "skill",
          skillName: "conventional-commits",
          inputJson: "{}",
          result: "",
          complete: false,
        },
        {
          type: "tool_call",
          id: "run",
          name: "execute_command",
          inputJson: "{}",
          result: "{}",
          complete: true,
        },
      ],
    };
    const { container, rerender } = render(
      <MessageBubble message={message} streaming={true} />,
    );
    expect(container.querySelectorAll(".tool-group-block")).toHaveLength(0);
    expect(screen.getByRole("button", { name: /load_skill/i })).toBeTruthy();
    rerender(
      <MessageBubble
        message={{
          ...message,
          blocks: message.blocks.map((block) =>
            block.type === "skill_load"
              ? {
                  ...block,
                  complete: true,
                  result: JSON.stringify({ status: "success" }),
                }
              : block,
          ),
        }}
        streaming={true}
      />,
    );
    expect(screen.getByRole("button", { name: /load_skill/i })).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(TOOL_GROUP_SETTLE_MS_FOR_TEST);
    });
    expect(container.querySelectorAll(".tool-group-block")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /load_skill/i })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", {
        name: /tools explored 1 file · ran 1 command · loaded 1 skill/i,
      }),
    );
    expect(
      Array.from(
        container.querySelectorAll(".tool-group-children .tool-call-name"),
        (node) => node.textContent,
      ),
    ).toEqual(["read_file", "load_skill", "execute_command"]);
  });

  it("collapses completed skill loads with adjacent thinking and tools", () => {
    const message: ChatMessage = {
      id: "assistant-skill-activity",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        ...[0, 1, 2].flatMap((index) => [
          {
            type: "thinking" as const,
            id: `thinking-${index}`,
            text: `Reasoning ${index}`,
            complete: true,
          },
          {
            type: "tool_call" as const,
            id: `tool-${index}`,
            name: "execute_command",
            inputJson: "{}",
            result: JSON.stringify({ exit_code: 0 }),
            complete: true,
          },
        ]),
        {
          type: "skill_load",
          id: "skill",
          skillName: "gram-demo-seed",
          inputJson: "{}",
          result: JSON.stringify({ status: "success" }),
          complete: true,
        },
      ],
    };

    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );
    const activity = screen.getByRole("button", {
      name: /activity 3 thinking steps · 4 tool calls · ran 3 commands · loaded 1 skill/i,
    });
    expect(
      container.querySelector(".assistant-blocks > .tool-call-block"),
    ).toBeNull();

    fireEvent.click(activity);
    expect(screen.queryByRole("button", { name: /load_skill/i })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", {
        name: /tools ran 1 command · loaded 1 skill/i,
      }),
    );
    expect(screen.getByRole("button", { name: /load_skill/i })).toBeTruthy();
  });

  it("collapses three completed cycles during streaming and preserves nested disclosures", () => {
    const message: ChatMessage = {
      id: "assistant-activity",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        {
          type: "tool_call",
          id: "before",
          name: "codebase_search",
          inputJson: "{}",
          result: JSON.stringify({ ok: true }),
          complete: true,
        },
        ...[0, 1, 2].flatMap((index) => [
          {
            type: "thinking" as const,
            id: `thinking-${index}`,
            text: `Reasoning ${index}`,
            complete: true,
          },
          {
            type: "tool_call" as const,
            id: `tool-${index}`,
            name: "read_file",
            inputJson: "{}",
            result: JSON.stringify({ ok: true }),
            complete: true,
          },
        ]),
        {
          type: "tool_call",
          id: "running",
          name: "execute_command",
          inputJson: JSON.stringify({ command: "npm test" }),
          result: "",
          complete: false,
        },
      ],
    };

    const { container } = render(
      <MessageBubble message={message} streaming={true} />,
    );
    const activity = screen.getByRole("button", {
      name: /activity 3 thinking steps · 4 tool calls · explored 3 files · 1 other call/i,
    });
    expect(activity.getAttribute("aria-expanded")).toBe("false");
    expect(
      container.querySelectorAll(".activity-group-children .thinking-block"),
    ).toHaveLength(0);
    expect(
      screen.getByRole("button", { name: "Command details" }),
    ).toBeTruthy();
    expect(
      container.querySelector(".activity-group-block .tool-running-command"),
    ).toBeNull();

    fireEvent.click(activity);
    expect(activity.getAttribute("aria-expanded")).toBe("true");
    expect(
      container.querySelectorAll(".activity-group-children .thinking-block"),
    ).toHaveLength(3);
    expect(
      container.querySelectorAll(".activity-group-children .tool-call-block"),
    ).toHaveLength(4);
    expect(
      container.querySelectorAll(".activity-group-children .tool-group-block"),
    ).toHaveLength(0);
    expect(
      container.querySelectorAll(".assistant-blocks > .tool-call-block"),
    ).toHaveLength(1);
    fireEvent.click(screen.getAllByRole("button", { name: "Thinking" })[0]);
    expect(screen.getByText("Reasoning 0")).toBeTruthy();
  });
});

describe("MessageBubble slash-command rendering", () => {
  it("renders standalone slash command as a tool-call-style block with args", () => {
    const message: ChatMessage = {
      id: "user-1",
      role: "user",
      content: "/review src/agent/webview/App.tsx",
      timestamp: Date.now(),
      blocks: [],
      isSlashCommand: true,
      slashCommandLabel: "/review src/agent/webview/App.tsx",
    };

    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );

    expect(container.querySelector(".tool-call-block")).toBeTruthy();
    expect(screen.getByText("/review")).toBeTruthy();
    expect(screen.getByText("src/agent/webview/App.tsx")).toBeTruthy();
    expect(
      container.querySelector(".slash-standalone-command-args"),
    ).toBeTruthy();
    expect(container.querySelector(".user-content")).toBeNull();
  });

  it("renders slash command chip in attachment row for non-standalone user text", () => {
    const message: ChatMessage = {
      id: "user-2",
      role: "user",
      content: "Please run this\n[Attached: src/agent/webview/App.tsx]",
      timestamp: Date.now(),
      blocks: [],
      isSlashCommand: true,
      slashCommandLabel: "/snapshot latest",
    };

    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );

    expect(container.querySelector(".user-attachments")).toBeTruthy();
    expect(
      container.querySelector(".user-attachment-slash-command"),
    ).toBeTruthy();
    expect(screen.getByText("/snapshot latest")).toBeTruthy();
    expect(container.querySelector(".user-slash-command-tool-call")).toBeNull();
  });

  it("renders attachment markers as basename chips and removes them from the message body", () => {
    const message: ChatMessage = {
      id: "user-3",
      role: "user",
      content:
        "Please inspect this file\n[Attached: src/agent/webview/App.tsx]",
      timestamp: Date.now(),
      blocks: [],
    };

    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );

    expect(container.querySelector(".user-attachments")).toBeTruthy();
    expect(screen.getByText("App.tsx")).toBeTruthy();
    expect(
      screen.queryByText("[Attached: src/agent/webview/App.tsx]"),
    ).toBeNull();
    expect(screen.getByText("Please inspect this file")).toBeTruthy();
  });

  it("opens an attached file chip in the editor", () => {
    const onOpenFile = vi.fn();
    const message: ChatMessage = {
      id: "user-attached-file",
      role: "user",
      content: "Please inspect this file\n[Attached: README.md]",
      timestamp: Date.now(),
      blocks: [],
    };

    render(
      <MessageBubble
        message={message}
        streaming={false}
        onOpenFile={onOpenFile}
      />,
    );

    fireEvent.click(screen.getByText("README.md"));
    expect(onOpenFile).toHaveBeenCalledWith("README.md");
  });

  it("renders named chips for attached documents without a text marker", () => {
    const message: ChatMessage = {
      id: "user-document",
      role: "user",
      content: "Summarise this report",
      timestamp: Date.now(),
      blocks: [],
      displayMedia: {
        images: [],
        documents: [{ name: "report.pdf", mimeType: "application/pdf" }],
      },
    };

    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );

    const chip = container.querySelector(".user-attachment-document");
    expect(chip?.textContent).toContain("report.pdf");
    expect(chip?.getAttribute("title")).toBe("application/pdf");
    expect(screen.getByText("Summarise this report")).toBeTruthy();
  });

  it("replaces the generic file marker with named document chips", () => {
    const message: ChatMessage = {
      id: "user-document-marker",
      role: "user",
      content: "[1 file attached]\nSummarise this report",
      timestamp: Date.now(),
      blocks: [],
      displayMedia: {
        images: [],
        documents: [{ name: "report.pdf", mimeType: "application/pdf" }],
      },
    };

    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );

    expect(screen.getByText("report.pdf")).toBeTruthy();
    expect(screen.queryByText("1 file attached")).toBeNull();
    expect(container.querySelector(".user-attachment-media")).toBeNull();
  });

  it("renders attached image previews above user message text", () => {
    const message: ChatMessage = {
      id: "user-image",
      role: "user",
      content: "[1 image attached]\nPlease inspect this screenshot",
      timestamp: Date.now(),
      blocks: [],
      displayMedia: {
        images: [
          {
            name: "screenshot.png",
            mimeType: "image/png",
            src: "data:image/png;base64,abc123",
          },
        ],
        documents: [],
      },
    };

    const onOpenImageInEditor = vi.fn();
    const { container } = render(
      <MessageBubble
        message={message}
        streaming={false}
        onOpenImageInEditor={onOpenImageInEditor}
      />,
    );

    const preview = container.querySelector(
      ".user-image-preview",
    ) as HTMLImageElement;
    expect(preview).toBeTruthy();
    expect(preview.src).toBe("data:image/png;base64,abc123");
    expect(preview.alt).toBe("screenshot.png");
    expect(screen.getByText("1 image attached")).toBeTruthy();
    expect(screen.getByText("Please inspect this screenshot")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Open screenshot.png" }),
    );
    const dialog = screen.getByRole("dialog", { name: "screenshot.png" });
    expect(dialog.parentElement).toBe(document.body);
    expect(container.contains(dialog)).toBe(false);
    const fullPreview = dialog.querySelector(
      ".user-image-lightbox-image",
    ) as HTMLImageElement;
    expect(fullPreview).toBeTruthy();
    expect(fullPreview.src).toBe("data:image/png;base64,abc123");

    fireEvent.click(
      screen.getByRole("button", { name: "Open image in editor" }),
    );
    expect(onOpenImageInEditor).toHaveBeenCalledWith(
      message.displayMedia?.images[0],
    );
    expect(screen.queryByRole("dialog", { name: "screenshot.png" })).toBeNull();

    // Clicking the expanded image itself also closes the lightbox.
    fireEvent.click(
      screen.getByRole("button", { name: "Open screenshot.png" }),
    );
    const reopened = screen
      .getByRole("dialog", { name: "screenshot.png" })
      .querySelector(".user-image-lightbox-image") as HTMLImageElement;
    expect(reopened).toBeTruthy();
    fireEvent.click(reopened);
    expect(screen.queryByRole("dialog", { name: "screenshot.png" })).toBeNull();
  });

  it("renders generated images immediately after the tool group that produced them", () => {
    const message: ChatMessage = {
      id: "assistant-generated-images",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        { type: "text", text: "I will refine the texture." },
        {
          type: "tool_call",
          id: "inspect-reference",
          name: "read_file",
          inputJson: JSON.stringify({ path: "reference.png" }),
          result: "inspected",
          complete: true,
        },
        {
          type: "thinking",
          id: "thinking-1",
          text: "Preparing the revised prompt.",
          complete: true,
        },
        {
          type: "tool_call",
          id: "generate-texture",
          name: "generate_image",
          inputJson: JSON.stringify({ prompt: "warm-white sheeting" }),
          result: JSON.stringify({ status: "accepted", generated_count: 2 }),
          resultImages: [
            { mimeType: "image/png", data: "Zmlyc3Q=" },
            { mimeType: "image/webp", data: "c2Vjb25k" },
          ],
          complete: true,
        },
      ],
      displayMedia: {
        images: [
          {
            name: "generated-image-1.png",
            mimeType: "image/png",
            src: "data:image/png;base64,Zmlyc3Q=",
          },
          {
            name: "generated-image-2.webp",
            mimeType: "image/webp",
            src: "data:image/webp;base64,c2Vjb25k",
          },
        ],
        documents: [],
      },
    };

    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );

    const blocks = container.querySelector(".assistant-blocks");
    const imagePreviews = blocks?.querySelector(".user-image-previews");
    expect(imagePreviews).toBeTruthy();
    expect(imagePreviews?.querySelectorAll(".user-image-preview")).toHaveLength(
      2,
    );
    expect(
      imagePreviews?.previousElementSibling?.classList.contains(
        "tool-call-block",
      ),
    ).toBe(true);
    expect(
      blocks?.firstElementChild?.classList.contains("assistant-content"),
    ).toBe(true);
  });

  it("renders inline code and fenced code blocks in user text", () => {
    const message: ChatMessage = {
      id: "user-code-markdown",
      role: "user",
      content:
        "Please run `npm test` after this:\n```ts\nconst answer = 42;\n```",
      timestamp: Date.now(),
      blocks: [],
    };

    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );

    const inlineCode = Array.from(
      container.querySelectorAll(".user-content code"),
    ).find((node) => node.textContent === "npm test");
    expect(inlineCode).toBeTruthy();

    const fencedCode = container.querySelector(
      ".user-content pre code.language-ts",
    );
    expect(fencedCode?.textContent).toBe("const answer = 42;");
  });

  it("copies fenced code blocks independently from the whole message", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const fullMarkdown = [
      "First:",
      "```ts",
      "const first = 1;",
      "```",
      "Second:",
      "```sh",
      "npm test",
      "```",
    ].join("\n");
    const message: ChatMessage = {
      id: "assistant-code-copy",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [{ type: "text", text: fullMarkdown }],
    };

    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );
    const codeCopyButtons = screen.getAllByRole("button", {
      name: "Copy code block",
    });
    expect(codeCopyButtons).toHaveLength(2);
    expect(codeCopyButtons[0]?.getAttribute("aria-live")).toBe("polite");

    fireEvent.click(codeCopyButtons[0]!);
    fireEvent.click(codeCopyButtons[1]!);

    await vi.waitFor(() => {
      expect(writeText).toHaveBeenNthCalledWith(1, "const first = 1;");
      expect(writeText).toHaveBeenNthCalledWith(2, "npm test");
    });

    const messageCopyButton = container.querySelector(
      ".assistant-content > .copy-button",
    ) as HTMLButtonElement;
    fireEvent.click(messageCopyButton);

    await vi.waitFor(() => {
      expect(writeText).toHaveBeenNthCalledWith(3, fullMarkdown);
    });
  });

  it("uses only the block-level control for a standalone fenced code response", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const message: ChatMessage = {
      id: "assistant-standalone-code-copy",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        {
          type: "text",
          text: "\n````ts\nconst fence = '```';\n````\n",
        },
      ],
    };

    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );
    expect(
      container.querySelector(".assistant-content > .copy-button"),
    ).toBeNull();

    const codeCopyButton = screen.getByRole("button", {
      name: "Copy code block",
    });
    fireEvent.click(codeCopyButton);

    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("const fence = '```';");
    });
  });

  it("does not add copy controls until a fenced code block is closed", () => {
    const message: ChatMessage = {
      id: "assistant-open-code-fence",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [{ type: "text", text: "```ts\nconst pending = true;" }],
    };

    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );

    expect(container.querySelector("pre code")?.textContent).toBe(
      "const pending = true;",
    );
    expect(
      screen.queryByRole("button", { name: "Copy code block" }),
    ).toBeNull();
  });

  it("renders Markdown task-list markers without native input controls", () => {
    const message: ChatMessage = {
      id: "assistant-task-list",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        {
          type: "text",
          text: "- [ ] Run the smoke test\n- [x] Build passes",
        },
      ],
    };

    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );

    const markers = container.querySelectorAll(".markdown-task-checkbox");
    expect(markers).toHaveLength(2);
    expect(
      markers[0]?.classList.contains("markdown-task-checkbox-checked"),
    ).toBe(false);
    expect(
      markers[1]?.classList.contains("markdown-task-checkbox-checked"),
    ).toBe(true);
    expect(container.querySelector(".markdown-body input")).toBeNull();
    expect(screen.getByText("Run the smoke test")).toBeTruthy();
    expect(screen.getByText("Build passes")).toBeTruthy();
  });

  it("renders inline @path mentions as clickable file links in user text", () => {
    const onOpenFile = vi.fn();
    const message: ChatMessage = {
      id: "user-inline-mention",
      role: "user",
      content: "Please check @src/agent/webview/App.tsx before continuing",
      timestamp: Date.now(),
      blocks: [],
    };

    const { container } = render(
      <MessageBubble
        message={message}
        streaming={false}
        onOpenFile={onOpenFile}
      />,
    );

    const fileLink = container.querySelector(
      ".file-path-link",
    ) as HTMLAnchorElement;
    expect(fileLink).toBeTruthy();
    expect(fileLink.textContent).toBe("@src/agent/webview/App.tsx");

    fireEvent.click(fileLink);
    expect(onOpenFile).toHaveBeenCalledWith(
      "src/agent/webview/App.tsx",
      undefined,
    );
  });

  it("renders inline directory paths as clickable links in user text", () => {
    const onOpenFile = vi.fn();
    const message: ChatMessage = {
      id: "user-inline-directory-mention",
      role: "user",
      content: "Please check @src/agent/webview/components before continuing",
      timestamp: Date.now(),
      blocks: [],
    };

    const { container } = render(
      <MessageBubble
        message={message}
        streaming={false}
        onOpenFile={onOpenFile}
      />,
    );

    const fileLink = container.querySelector(
      ".file-path-link",
    ) as HTMLAnchorElement;
    expect(fileLink).toBeTruthy();
    expect(fileLink.textContent).toBe("@src/agent/webview/components");

    fireEvent.click(fileLink);
    expect(onOpenFile).toHaveBeenCalledWith(
      "src/agent/webview/components",
      undefined,
    );
  });

  it("opens inline @path:line mentions at the referenced line", () => {
    const onOpenFile = vi.fn();
    const message: ChatMessage = {
      id: "user-inline-mention-line",
      role: "user",
      content: "Please check @src/agent/webview/App.tsx:42 before continuing",
      timestamp: Date.now(),
      blocks: [],
    };

    const { container } = render(
      <MessageBubble
        message={message}
        streaming={false}
        onOpenFile={onOpenFile}
      />,
    );

    const fileLink = container.querySelector(
      ".file-path-link",
    ) as HTMLAnchorElement;
    expect(fileLink).toBeTruthy();
    expect(fileLink.textContent).toBe("@src/agent/webview/App.tsx:42");
    expect(fileLink.title).toContain("src/agent/webview/App.tsx:42");

    fireEvent.click(fileLink);
    expect(onOpenFile).toHaveBeenCalledWith("src/agent/webview/App.tsx", 42);
  });

  it("routes file links in background agent results to onOpenFile", () => {
    const onOpenFile = vi.fn();
    const message: ChatMessage = {
      id: "assistant-bg-result",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        {
          type: "bg_agent_result",
          sessionId: "bg-1",
          task: "Investigate",
          status: "completed",
          resultText: "The fix is in [App.tsx](src/agent/webview/App.tsx:42).",
        },
      ],
    };

    const { container } = render(
      <MessageBubble
        message={message}
        streaming={false}
        onOpenFile={onOpenFile}
      />,
    );

    const link = container.querySelector(
      ".bg-result-content a",
    ) as HTMLAnchorElement;
    expect(link).toBeTruthy();
    fireEvent.click(link);
    expect(onOpenFile).toHaveBeenCalledWith("src/agent/webview/App.tsx", 42);
  });

  it("renders detected question fallback options and dispatches selected payload", () => {
    const onAnswer = vi.fn();
    const onDismiss = vi.fn();
    const message: ChatMessage = {
      id: "assistant-1",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [{ type: "text", text: "Proceed?" }],
    };

    render(
      <MessageBubble
        message={message}
        streaming={false}
        detectedQuestion={{
          messageId: "assistant-1",
          kind: "yes_no",
          prompt: "Proceed?",
          options: [
            { label: "Yes", payload: "Yes, proceed with test updates." },
            { label: "No", payload: "No" },
          ],
        }}
        onDetectedQuestionAnswer={onAnswer}
        onDismissDetectedQuestion={onDismiss}
      />,
    );

    expect(screen.getByText("Detected choice prompt")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(onAnswer).toHaveBeenCalledWith("Yes, proceed with test updates.");
    expect(onDismiss).toHaveBeenCalledWith("assistant-1");
  });

  it("does not render detected question fallback when a final Continue CTA is visible", () => {
    const message: ChatMessage = {
      id: "assistant-final-with-detected-question",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [{ type: "text", text: "Should I continue?" }],
      finalMarker: {
        status: "completed",
        source: "tool",
        summary: "Ready to continue.",
      },
    };

    render(
      <MessageBubble
        message={message}
        streaming={false}
        detectedQuestion={{
          messageId: "assistant-final-with-detected-question",
          kind: "yes_no",
          prompt: "Should I continue?",
          options: [
            { label: "Yes", payload: "Yes" },
            { label: "No", payload: "No" },
          ],
        }}
        onDetectedQuestionAnswer={vi.fn()}
        onDismissDetectedQuestion={vi.fn()}
        onFinalMarkerContinue={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
    expect(screen.queryByText("Detected choice prompt")).toBeNull();
    expect(screen.queryByRole("button", { name: "Yes" })).toBeNull();
  });

  it("collapses detected question options after the first 6 and expands on demand", () => {
    const onAnswer = vi.fn();
    const onDismiss = vi.fn();
    const message: ChatMessage = {
      id: "assistant-3",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [{ type: "text", text: "Pick one" }],
    };

    render(
      <MessageBubble
        message={message}
        streaming={false}
        detectedQuestion={{
          messageId: "assistant-3",
          kind: "single_choice",
          prompt: "Pick one",
          options: [
            { label: "One", payload: "One" },
            { label: "Two", payload: "Two" },
            { label: "Three", payload: "Three" },
            { label: "Four", payload: "Four" },
            { label: "Five", payload: "Five" },
            { label: "Six", payload: "Six" },
            { label: "Seven", payload: "Seven" },
            { label: "Eight", payload: "Eight" },
          ],
        }}
        onDetectedQuestionAnswer={onAnswer}
        onDismissDetectedQuestion={onDismiss}
      />,
    );

    expect(screen.getByRole("button", { name: "One" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Six" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Seven" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Eight" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show 2 more" }));

    expect(screen.getByRole("button", { name: "Seven" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Eight" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show 2 more" })).toBeNull();
  });

  it("renders final marker UI for completed historical messages", () => {
    const message: ChatMessage = {
      id: "assistant-final-historical",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [{ type: "text", text: "Earlier completed response." }],
      finalMarker: {
        status: "completed",
        source: "tool",
      },
    };

    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );

    expect(screen.getByText("Earlier completed response.")).toBeTruthy();
    expect(screen.getByText("Task complete")).toBeTruthy();
    expect(container.querySelector(".assistant-final-region")).toBeTruthy();
    expect(container.querySelector(".assistant-message-final")).toBeNull();
  });

  it("does not show the empty response fallback for marker-only final messages", () => {
    const message: ChatMessage = {
      id: "assistant-final-marker-only",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [],
      finalMarker: {
        status: "completed",
        source: "tool",
        summary: "Completed with no text body.",
      },
    };

    render(<MessageBubble message={message} streaming={false} />);

    expect(screen.getByText("Task complete")).toBeTruthy();
    expect(screen.getByText("Completed with no text body.")).toBeTruthy();
    expect(screen.queryByText("(No response)")).toBeNull();
  });

  it.each([undefined, "Short summary"])(
    "renders result-only and distinct result content (summary=%s)",
    (summary) => {
      render(
        <MessageBubble
          message={{
            id: "result-content",
            role: "assistant",
            content: "",
            timestamp: 1,
            blocks: [],
            finalMarker: {
              status: "blocked",
              source: "tool",
              summary,
              result: { type: "text", text: "Full result body" },
            },
          }}
          streaming={false}
        />,
      );
      expect(screen.getByText("Full result body")).toBeTruthy();
      if (summary) expect(screen.getByText(summary)).toBeTruthy();
      expect(screen.queryByText("(No response)")).toBeNull();
    },
  );

  it("shows continuation text even without an action handler", () => {
    render(
      <MessageBubble
        message={{
          id: "readonly-next-step",
          role: "assistant",
          content: "",
          timestamp: 1,
          blocks: [],
          finalMarker: {
            status: "blocked",
            source: "tool",
            continueAction: {
              label: "Retry",
              prompt:
                "Retry when the service is ready.\nKeep the existing scope.",
            },
          },
        }}
        streaming={false}
      />,
    );
    expect(
      screen.getByText(
        "Retry when the service is ready. Keep the existing scope.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("copies final marker summaries as Markdown", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const message: ChatMessage = {
      id: "assistant-final-copy",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [],
      finalMarker: {
        status: "completed",
        source: "tool",
        summary: "**Done**\n\n- Validated `npm test`.",
      },
    };

    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );

    const copyButton = container.querySelector(
      ".final-marker-summary .copy-button",
    ) as HTMLButtonElement | null;
    expect(copyButton).toBeTruthy();

    fireEvent.click(copyButton!);
    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        "**Done**\n\n- Validated `npm test`.",
      );
    });
  });

  it("renders explicit final marker CTA below the marker text when visible", () => {
    const onContinue = vi.fn();
    const message: ChatMessage = {
      id: "assistant-final-visible",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [{ type: "text", text: "Latest completed response." }],
      finalMarker: {
        status: "completed",
        source: "tool",
        summary: "Ready for the next step.",
        continueAction: {
          label: "Implement this",
          prompt: "Please implement this plan.",
        },
      },
    };

    const { container } = render(
      <MessageBubble
        message={message}
        streaming={false}
        onFinalMarkerContinue={onContinue}
      />,
    );

    const finalRegion = container.querySelector(".assistant-final-region");
    const header = container.querySelector(".final-marker-header");
    const actions = container.querySelector(".final-marker-actions");
    expect(finalRegion).toBeTruthy();
    expect(container.querySelector(".assistant-message-final")).toBeNull();
    expect(header).toBeTruthy();
    expect(header?.textContent).toContain("Task complete");
    expect(actions).toBeTruthy();
    expect(actions?.textContent).toContain("Ready for the next step.");
    expect(actions?.querySelector(".final-marker-continue")?.tagName).toBe(
      "BUTTON",
    );
    const button = screen.getByRole("button", { name: "Implement this" });
    expect(button).toBeTruthy();
    expect(screen.getByText("Please implement this plan.")).toBeTruthy();
    expect(
      button
        .closest(".final-marker-next-step")
        ?.querySelector(".final-marker-continue-prompt")?.textContent,
    ).toBe("Please implement this plan.");
    const nextStep = button.closest(".final-marker-next-step")!;
    expect(nextStep.lastElementChild).toBe(button);
    expect(
      nextStep.firstElementChild?.classList.contains(
        "final-marker-next-step-content",
      ),
    ).toBe(true);
    expect(onContinue).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(onContinue).toHaveBeenCalledWith("Please implement this plan.");
    expect(finalRegion?.textContent).not.toContain(
      "Latest completed response.",
    );
  });

  it("hides legacy next steps on waiting-for-input cards", () => {
    const message: ChatMessage = {
      id: "waiting-with-next-step",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [],
      finalMarker: {
        status: "waiting_for_user",
        source: "tool",
        summary: "Please provide the missing file.",
        continueAction: {
          label: "Do more work",
          prompt: "Continue the next phase",
        },
      },
    };
    const { container } = render(
      <MessageBubble
        message={message}
        streaming={false}
        onFinalMarkerContinue={vi.fn()}
      />,
    );
    expect(container.textContent).toContain("Waiting for input");
    expect(container.textContent).toContain("Please provide the missing file.");
    expect(container.querySelector(".final-marker-next-step")).toBeNull();
    expect(screen.queryByRole("button", { name: "Do more work" })).toBeNull();
  });

  it("renders a default Continue CTA for completed final markers without explicit continuation", () => {
    const onContinue = vi.fn();
    const message: ChatMessage = {
      id: "assistant-final-default-continue",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [],
      finalMarker: {
        status: "completed",
        source: "tool",
        summary: "All requested work is complete.",
      },
    };

    render(
      <MessageBubble
        message={message}
        streaming={false}
        onFinalMarkerContinue={onContinue}
      />,
    );

    const button = screen.getByRole("button", { name: "Continue" });
    expect(button).toBeTruthy();
    expect(
      button
        .closest(".final-marker-next-step")
        ?.querySelector(".final-marker-continue-prompt"),
    ).toBeNull();
    expect(screen.queryByText("Next step")).toBeNull();
    fireEvent.click(button);
    expect(onContinue).toHaveBeenCalledWith(
      "Continue working from where you left off. Before deciding the overall task is complete, re-check the original user request. If the completed work is a phase, handover, or scoped subtask, treat that boundary as a navigation point—not proof of overall completion—and locate and inspect its parent/source-of-truth plan, following references outward through higher-level plans if nested. Within the scope the user actually requested, identify and begin the next explicit unfinished phase, plan item, subtask, or validation step. If it needs a missing decision or prerequisite, surface that blocker. Do not invent work or broaden scope. Only if the user's full request is complete, briefly confirm that no work remains.",
    );
  });

  it("renders an Auto Continue stopped indicator on final markers", () => {
    const message: ChatMessage = {
      id: "assistant-final-auto-stopped",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [],
      finalMarker: {
        status: "completed",
        source: "tool",
        summary: "Still has follow-up context.",
        autoContinueStopReason:
          "Auto Continue stopped after 10 turns to avoid an infinite loop.",
      },
    };

    const { container } = render(
      <MessageBubble
        message={message}
        streaming={false}
        onFinalMarkerContinue={vi.fn()}
      />,
    );

    const stopped = container.querySelector(
      ".final-marker-auto-continue-stopped",
    );
    expect(stopped).toBeTruthy();
    expect(stopped?.textContent).toContain(
      "Auto Continue stopped after 10 turns to avoid an infinite loop.",
    );
  });

  it("renders a default Continue CTA when legacy tool suppression is present", () => {
    const message: ChatMessage = {
      id: "assistant-final-legacy-suppressed-continue",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [],
      finalMarker: {
        status: "completed",
        source: "tool",
        summary: "All requested work is complete.",
        continueActionSuppressed: true,
      },
    };

    render(
      <MessageBubble
        message={message}
        streaming={false}
        onFinalMarkerContinue={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
  });

  it("does not render a default Continue CTA when the action was consumed by the UI", () => {
    const message: ChatMessage = {
      id: "assistant-final-consumed-continue",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [],
      finalMarker: {
        status: "completed",
        source: "tool",
        summary: "All requested work is complete.",
        continueActionConsumed: true,
      },
    };

    render(
      <MessageBubble
        message={message}
        streaming={false}
        onFinalMarkerContinue={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  });

  it("does not render a default Continue CTA for blocked final markers", () => {
    const message: ChatMessage = {
      id: "assistant-final-blocked-no-default",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [],
      finalMarker: {
        status: "blocked",
        source: "tool",
        summary: "Cannot proceed without credentials.",
      },
    };

    render(
      <MessageBubble
        message={message}
        streaming={false}
        onFinalMarkerContinue={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  });

  it("renders final marker summaries with normal markdown and file links", () => {
    const onOpenFile = vi.fn();
    const message: ChatMessage = {
      id: "assistant-final-markdown",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [],
      finalMarker: {
        status: "completed",
        source: "tool",
        summary:
          "Implemented **markdown summaries** and validated `MessageBubble`. See @src/agent/webview/components/MessageBubble.tsx:424.",
      },
    };

    const { container } = render(
      <MessageBubble
        message={message}
        streaming={false}
        onOpenFile={onOpenFile}
      />,
    );

    const finalRegion = container.querySelector(".assistant-final-region");
    const summary = finalRegion?.querySelector(".final-marker-summary");
    expect(summary?.querySelector(".markdown-body")).toBeTruthy();
    expect(summary?.querySelector("strong")?.textContent).toBe(
      "markdown summaries",
    );

    const fileLink = summary?.querySelector(
      ".file-path-link",
    ) as HTMLAnchorElement | null;
    expect(fileLink?.textContent).toBe(
      "@src/agent/webview/components/MessageBubble.tsx:424",
    );

    fireEvent.click(fileLink as HTMLAnchorElement);
    expect(onOpenFile).toHaveBeenCalledWith(
      "src/agent/webview/components/MessageBubble.tsx",
      424,
    );
  });

  it("wires final marker special block popouts to the normal special block handler", async () => {
    const onOpenSpecialBlockPanel = vi.fn();
    const message: ChatMessage = {
      id: "assistant-final-special-block",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [],
      finalMarker: {
        status: "completed",
        source: "tool",
        summary: "```mermaid\ngraph TD\n  A --> B\n```",
      },
    };

    const { container } = render(
      <MessageBubble
        message={message}
        streaming={false}
        onOpenSpecialBlockPanel={onOpenSpecialBlockPanel}
      />,
    );

    const popout = container.querySelector(
      ".final-marker-summary .special-block-popout",
    ) as HTMLButtonElement | null;
    expect(popout).toBeTruthy();

    fireEvent.click(popout as HTMLButtonElement);
    expect(onOpenSpecialBlockPanel).toHaveBeenCalledWith({
      kind: "mermaid",
      source: "graph TD\n  A --> B",
    });
    await waitFor(() => {
      expect(
        container.querySelector(".final-marker-summary .mermaid-render svg"),
      ).toBeTruthy();
    });
  });

  it("scopes final marker highlighting to the final marker region", () => {
    const message: ChatMessage = {
      id: "assistant-final-with-prior-blocks",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        { type: "text", text: "I will verify this first." },
        {
          type: "tool_call",
          id: "tool-verify",
          name: "execute_command",
          inputJson: JSON.stringify({ command: "npm test" }),
          result: JSON.stringify({ ok: true }),
          complete: true,
        },
      ],
      finalMarker: {
        status: "completed",
        source: "tool",
        summary: "Done — the final summary only should be highlighted.",
        toolCall: {
          id: "final-1",
          name: "set_task_status",
          inputJson: JSON.stringify({
            status: "completed",
            summary: "Done — the final summary only should be highlighted.",
          }),
          result: JSON.stringify({ ok: true }),
        },
      },
    };

    const { container } = render(
      <MessageBubble message={message} streaming={false} />,
    );

    const finalRegion = container.querySelector(".assistant-final-region");
    expect(screen.getByText("I will verify this first.")).toBeTruthy();
    expect(screen.getByText("Task complete")).toBeTruthy();
    expect(finalRegion).toBeTruthy();
    expect(finalRegion?.textContent).toContain("Task complete");
    expect(finalRegion?.textContent).toContain(
      "Done — the final summary only should be highlighted.",
    );
    expect(finalRegion?.textContent).not.toContain("I will verify this first.");
    const finalTool = finalRegion?.querySelector(".tool-call-block");
    expect(finalTool).toBeTruthy();
    expect(finalTool?.textContent).toContain("set_task_status");
    expect(finalTool?.textContent).not.toContain('"status"');

    const finalToolHeader = finalRegion?.querySelector(
      ".final-marker-tool-call .tool-call-header",
    );
    expect(finalToolHeader).toBeTruthy();
    fireEvent.click(finalToolHeader!);
    expect(finalRegion?.textContent).toContain('"status"');
    expect(finalRegion?.textContent).toContain('"completed"');
    expect(finalRegion?.textContent).toContain('"summary"');
  });

  it("restores provider-prefixed built-in tool names with normal group labels", () => {
    const restored = agentMessagesToChatMessages([
      { role: "user", content: "check spacing" },
      {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "tool-1",
            name: "functions.apply_diff",
            input: { path: "src/agent/webview/styles/chat.css" },
          },
          {
            type: "text",
            text: "The selector is now limited to real runtime block classes.",
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "tool-1",
            content: JSON.stringify({ status: "accepted" }),
          },
        ],
      },
    ]);
    const assistant = restored.find(
      (message): message is ChatMessage => message.role === "assistant",
    );

    expect(assistant?.blocks[0]).toMatchObject({
      type: "tool_call",
      name: "apply_diff",
    });
    const { container } = render(
      <MessageBubble message={assistant!} streaming={false} />,
    );
    const blocks = container.querySelector(".assistant-blocks");
    const toolCall = blocks?.children[0];
    const textBlock = blocks?.children[1];

    expect(screen.getByRole("button", { name: /^apply_diff/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /1 other call/i })).toBeNull();
    expect(toolCall?.classList.contains("tool-call-block")).toBe(true);
    expect(textBlock?.classList.contains("assistant-content")).toBe(true);
    expect(toolCall?.nextElementSibling).toBe(textBlock);
  });

  it("renders restored successful tools collapsed immediately on mount and tab remount", () => {
    vi.useFakeTimers();
    const message: ChatMessage = {
      id: "restored-streaming-message",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        {
          type: "tool_call",
          id: "completed-tool",
          name: "read_file",
          inputJson: JSON.stringify({ path: "src/one.ts" }),
          result: "file contents",
          complete: true,
        },
        {
          type: "tool_call",
          id: "running-tool",
          name: "execute_command",
          inputJson: JSON.stringify({ command: "npm test" }),
          result: "",
          complete: false,
        },
      ],
    };

    for (let mount = 0; mount < 2; mount += 1) {
      const { container, unmount } = render(
        <MessageBubble message={message} streaming={true} />,
      );
      const completed = screen.getByRole("button", { name: /^read_file/i });
      expect(completed.getAttribute("aria-expanded")).toBe("false");
      expect(container.querySelector(".tool-group-block")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Command details" }),
      ).toBeTruthy();
      expect(container.querySelector(".tool-running-command")).toBeTruthy();
      const initialMarkup = container.innerHTML;
      act(() => {
        vi.advanceTimersByTime(TOOL_GROUP_SETTLE_MS_FOR_TEST);
      });
      expect(container.innerHTML).toBe(initialMarkup);
      unmount();
    }
  });

  it("settles completed tools into a summary while streaming and keeps running tools standalone", () => {
    vi.useFakeTimers();

    let state = reducer(initialState, {
      type: "ADD_USER_MESSAGE",
      text: "inspect",
    });

    state = reducer(state, {
      type: "TOOL_START",
      toolCallId: "tool-1",
      toolName: "read_file",
    });
    const { rerender } = render(
      <MessageBubble
        message={state.messages[state.messages.length - 1] as ChatMessage}
        streaming={true}
      />,
    );
    state = reducer(state, {
      type: "TOOL_COMPLETE",
      toolCallId: "tool-1",
      toolName: "read_file",
      result: JSON.stringify({ ok: true }),
      durationMs: 5,
      input: { path: "src/one.ts" },
    });
    state = reducer(state, {
      type: "TOOL_START",
      toolCallId: "tool-2",
      toolName: "search_files",
    });
    state = reducer(state, {
      type: "TOOL_COMPLETE",
      toolCallId: "tool-2",
      toolName: "search_files",
      result: JSON.stringify({ total_matches: 2 }),
      durationMs: 7,
      input: { regex: "needle", path: "src" },
    });
    state = reducer(state, {
      type: "TOOL_START",
      toolCallId: "tool-3",
      toolName: "execute_command",
    });

    const assistant = state.messages[state.messages.length - 1] as ChatMessage;
    rerender(<MessageBubble message={assistant} streaming={true} />);

    expect(
      screen.queryByRole("button", { name: /tools explored/i }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: /read_file/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /search_files/i })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "execute_command" }),
    ).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(TOOL_GROUP_SETTLE_MS_FOR_TEST);
    });

    const streamingGroup = screen.getByRole("button", {
      name: /tools explored 1 file, 1 search/i,
    });
    expect(streamingGroup.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: /read_file/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /search_files/i })).toBeNull();
    expect(
      screen.getByRole("button", { name: "execute_command" }),
    ).toBeTruthy();

    state = reducer(state, {
      type: "TOOL_COMPLETE",
      toolCallId: "tool-3",
      toolName: "execute_command",
      result: JSON.stringify({ exit_code: 0 }),
      durationMs: 9,
      input: { command: "npm test" },
    });

    rerender(
      <MessageBubble
        message={state.messages[state.messages.length - 1] as ChatMessage}
        streaming={false}
      />,
    );

    const groupButton = screen.getByRole("button", {
      name: /tools explored 1 file, 1 search · ran 1 command/i,
    });
    expect(groupButton.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryAllByRole("button", { name: "Command" })).toHaveLength(
      0,
    );

    fireEvent.click(groupButton);
    expect(groupButton.getAttribute("aria-expanded")).toBe("true");
  });

  it("renders inline controls for running tool calls", () => {
    const onRevealTerminal = vi.fn();
    const onContinueInBackground = vi.fn();
    const onComplete = vi.fn();
    const onCancel = vi.fn();
    const message: ChatMessage = {
      id: "assistant-running-tool",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        {
          type: "tool_call",
          id: "tool-running",
          name: "execute_command",
          inputJson: JSON.stringify({ command: "npm test" }),
          result: "",
          complete: false,
        },
      ],
    };

    render(
      <MessageBubble
        message={message}
        streaming={true}
        onRevealToolCallTerminal={onRevealTerminal}
        onContinueToolCallInBackground={onContinueInBackground}
        onCompleteToolCall={onComplete}
        onCancelToolCall={onCancel}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Show the running terminal" }),
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Continue Command in background",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Complete Command" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel Command" }));

    expect(onRevealTerminal).toHaveBeenCalledWith("tool-running");
    expect(onContinueInBackground).toHaveBeenCalledWith("tool-running");
    expect(onComplete).toHaveBeenCalledWith("tool-running");
    expect(onCancel).toHaveBeenCalledWith("tool-running");
  });

  it("offers background continuation for inline-file commands", () => {
    const message: ChatMessage = {
      id: "assistant-inline-files",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        {
          type: "tool_call",
          id: "tool-inline-files",
          name: "execute_command",
          inputJson: JSON.stringify({
            command: "node {{file:script.js}}",
            files: [{ name: "script.js", content: "console.log('ok')" }],
          }),
          result: "",
          complete: false,
        },
      ],
    };

    render(
      <MessageBubble
        message={message}
        streaming={true}
        onContinueToolCallInBackground={vi.fn()}
        onCompleteToolCall={vi.fn()}
        onCancelToolCall={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("button", {
        name: "Continue Command in background",
      }),
    ).not.toBeNull();
  });

  it("offers background continuation while waiting for a background agent result", () => {
    const onContinueInBackground = vi.fn();
    const message: ChatMessage = {
      id: "assistant-background-result",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        {
          type: "tool_call",
          id: "tool-background-result",
          name: "get_background_result",
          inputJson: JSON.stringify({ sessionId: "bg-session-1" }),
          result: "",
          complete: false,
        },
      ],
    };

    render(
      <MessageBubble
        message={message}
        streaming={true}
        onContinueToolCallInBackground={onContinueInBackground}
        onCompleteToolCall={vi.fn()}
        onCancelToolCall={vi.fn()}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Continue get_background_result in background",
      }),
    );

    expect(onContinueInBackground).toHaveBeenCalledWith(
      "tool-background-result",
    );
  });

  it("does not render inline controls for completed tool calls", () => {
    const message: ChatMessage = {
      id: "assistant-complete-tool",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        {
          type: "tool_call",
          id: "tool-complete",
          name: "execute_command",
          inputJson: JSON.stringify({ command: "npm test" }),
          result: JSON.stringify({ exit_code: 0 }),
          complete: true,
          durationMs: 12,
        },
      ],
    };

    render(
      <MessageBubble
        message={message}
        streaming={false}
        onCompleteToolCall={vi.fn()}
        onCancelToolCall={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "Complete" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("renders MCP approval promotion actions for completed tool calls", () => {
    const onPromote = vi.fn();
    const message: ChatMessage = {
      id: "assistant-2",
      role: "assistant",
      content: "",
      timestamp: Date.now(),
      blocks: [
        {
          type: "tool_call",
          id: "tool-1",
          name: "notion__search",
          inputJson: JSON.stringify({ query: "docs" }),
          result: JSON.stringify({ ok: true }),
          complete: true,
          durationMs: 12,
          mcpApprovalPromotion: {
            serverName: "notion",
            bareToolName: "search",
            scopes: ["session", "project", "global"],
          },
        },
      ],
    };

    render(
      <MessageBubble
        message={message}
        streaming={false}
        onPromoteMcpToolApproval={onPromote}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /notion__search/i }));
    expect(screen.getByText("Remember this approval")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Allow whenever any project uses the tool",
      }),
    );
    expect(onPromote).toHaveBeenCalledWith({
      serverName: "notion",
      bareToolName: "search",
      scope: "global",
    });
    expect(
      screen.queryByRole("button", {
        name: "Allow whenever any project uses the tool",
      }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Allow for this chat session" }),
    ).toBeTruthy();
  });
});

describe("ask_user answer summary", () => {
  const askInput = {
    context: "Shared intro explaining the trade-off.",
    questions: [
      {
        id: "q1",
        type: "multiple_choice",
        question: "Which storage backend?",
        context: "SQLite is simpler; Postgres scales further.",
        options: ["SQLite", "Postgres"],
        recommended: "SQLite",
      },
    ],
  };
  const message: ChatMessage = {
    id: "assistant-ask",
    role: "assistant",
    content: "",
    timestamp: 1,
    blocks: [
      {
        type: "tool_call",
        id: "tool-ask",
        name: "ask_user",
        inputJson: JSON.stringify(askInput),
        result: '{"responses":[]}',
        complete: true,
      },
      {
        type: "question_answer",
        toolCallId: "tool-ask",
        items: [{ question: "Which storage backend?", answer: "Postgres" }],
      },
    ],
  };

  it("expands to show the original ask_user context and options", () => {
    render(<MessageBubble message={message} streaming={false} />);
    expect(screen.getByText("Your Answers")).toBeTruthy();
    expect(
      screen.queryByText("Shared intro explaining the trade-off."),
    ).toBeNull();

    const toggle = screen.getByRole("button", { name: /Show original/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      screen.getByText("Shared intro explaining the trade-off."),
    ).toBeTruthy();
    expect(
      screen.getByText("SQLite is simpler; Postgres scales further."),
    ).toBeTruthy();
    expect(screen.getByText("(recommended)")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Hide original/ }));
    expect(
      screen.queryByText("Shared intro explaining the trade-off."),
    ).toBeNull();
  });

  it("omits the toggle when the original request is unavailable", () => {
    render(
      <MessageBubble
        message={{ ...message, blocks: [message.blocks[1]!] }}
        streaming={false}
      />,
    );
    expect(screen.getByText("Which storage backend?")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Show original/ })).toBeNull();
  });
});
