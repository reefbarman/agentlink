// @vitest-environment jsdom

import type {
  ApprovalRequest,
  DecisionMessage,
} from "@agentlink/protocol/approval-transport";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/preact";

import { WriteCard } from "./WriteCard.js";

afterEach(cleanup);

describe("WriteCard", () => {
  it("reveals a file diff without resolving the approval", () => {
    const submit = vi.fn<(data: Omit<DecisionMessage, "type">) => void>();
    const onRevealDiff = vi.fn();
    const request: ApprovalRequest = {
      kind: "write",
      id: "diff-request-1",
      filePath: "src/example.ts",
      writeOperation: "modify",
    };

    render(
      <WriteCard
        request={request}
        submit={submit}
        followUpRef={{ current: "" }}
        onRevealDiff={onRevealDiff}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Reveal diff in editor" }),
    );

    expect(onRevealDiff).toHaveBeenCalledWith("diff-request-1");
    expect(submit).not.toHaveBeenCalled();
  });

  it("uses the shared outside-path rule layout and ordering", () => {
    const request: ApprovalRequest = {
      kind: "write",
      id: "outside-write-1",
      filePath: "/outside/project/src/example.ts",
      writeOperation: "modify",
      outsideWorkspace: true,
    };

    render(
      <WriteCard
        request={request}
        submit={vi.fn()}
        followUpRef={{ current: "" }}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Auto Approval Rules" }),
    );
    expect(screen.getByText("Matching path:")).toBeTruthy();
    const modeLabels = ["Prefix", "Exact", "Glob"];
    const modes = modeLabels.map((name) => screen.getByRole("radio", { name }));
    expect(modes.map((mode) => mode.parentElement?.textContent)).toEqual(
      modeLabels,
    );
    expect((modes[0] as HTMLInputElement).checked).toBe(true);
    expect(
      ["Session", "Project", "Global", "Skip"].map(
        (name) => screen.getByRole("button", { name }).textContent,
      ),
    ).toEqual(["Session", "Project", "Global", "Skip"]);
  });

  it("allows an outside file's folder for the session in one click", () => {
    const submit = vi.fn<(data: Omit<DecisionMessage, "type">) => void>();
    render(
      <WriteCard
        request={{
          kind: "write",
          id: "outside-write-quick",
          filePath: "/outside/project/src/example.ts",
          writeOperation: "modify",
          outsideWorkspace: true,
        }}
        submit={submit}
        followUpRef={{ current: "" }}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Allow Folder for Session" }),
    );
    expect(submit).toHaveBeenCalledWith({
      id: "outside-write-quick",
      decision: "accept-session",
      trustScope: "pattern",
      rulePattern: "/outside/project/src/",
      ruleMode: "prefix",
      followUp: undefined,
    });
  });

  it("offers no folder or rule options for files that always need approval", () => {
    const submit = vi.fn<(data: Omit<DecisionMessage, "type">) => void>();
    render(
      <WriteCard
        request={{
          kind: "write",
          id: "protected-write",
          filePath: ".agents/skills/demo/SKILL.md",
          writeOperation: "modify",
          alwaysRequiresApproval: true,
        }}
        submit={submit}
        followUpRef={{ current: "" }}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Allow Folder for Session" }),
    ).toBeNull();
    expect(screen.queryByText("Auto Approval Rules")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(submit).toHaveBeenCalledWith({
      id: "protected-write",
      decision: "accept",
      followUp: undefined,
    });
  });

  it("uses the same editor inside the workspace, plus an All files option", () => {
    const submit = vi.fn<(data: Omit<DecisionMessage, "type">) => void>();
    render(
      <WriteCard
        request={{
          kind: "write",
          id: "inside-write-1",
          filePath: "src/tools/example.ts",
          writeOperation: "modify",
        }}
        submit={submit}
        followUpRef={{ current: "" }}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Auto Approval Rules" }),
    );
    const input = () =>
      document.querySelector<HTMLTextAreaElement>(".rule-pattern-input")!;

    expect(
      (screen.getByRole("radio", { name: "Prefix" }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(input().value).toBe("src/tools/");
    fireEvent.click(screen.getByRole("radio", { name: "Glob" }));
    expect(input().value).toBe("src/tools/*");

    // Picking a match mode switched the rule on at Session scope.
    fireEvent.click(screen.getByRole("radio", { name: "All files" }));
    fireEvent.click(screen.getByRole("button", { name: "Save Rule & Accept" }));
    expect(submit).toHaveBeenCalledWith({
      id: "inside-write-1",
      decision: "accept-session",
      trustScope: "all-files",
      followUp: undefined,
    });
  });

  it("keeps a hand-edited pattern when the match mode changes", () => {
    render(
      <WriteCard
        request={{
          kind: "write",
          id: "outside-write-edited",
          filePath: "/outside/project/src/example.ts",
          writeOperation: "modify",
          outsideWorkspace: true,
        }}
        submit={vi.fn()}
        followUpRef={{ current: "" }}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Auto Approval Rules" }),
    );
    expect(screen.queryByRole("radio", { name: "All files" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Session" }));
    const input = () =>
      document.querySelector<HTMLTextAreaElement>(".rule-pattern-input")!;
    fireEvent.input(input(), { target: { value: "/outside/project/" } });
    fireEvent.click(screen.getByRole("radio", { name: "Exact" }));
    expect(input().value).toBe("/outside/project/");
  });

  it("defaults outside writes to a parent-folder prefix and swaps for Exact", () => {
    const submit = vi.fn<(data: Omit<DecisionMessage, "type">) => void>();
    const request: ApprovalRequest = {
      kind: "write",
      id: "outside-write-2",
      filePath: "/outside/project/src/example.ts",
      writeOperation: "create",
      outsideWorkspace: true,
    };

    render(
      <WriteCard
        request={request}
        submit={submit}
        followUpRef={{ current: "" }}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Auto Approval Rules" }),
    );
    const input = () =>
      document.querySelector<HTMLInputElement>(".rule-pattern-input")!;
    expect(input().value).toBe("/outside/project/src/");

    fireEvent.click(screen.getByRole("radio", { name: "Exact" }));
    expect(input().value).toBe("/outside/project/src/example.ts");
    fireEvent.click(screen.getByRole("radio", { name: "Prefix" }));
    expect(input().value).toBe("/outside/project/src/");

    fireEvent.click(screen.getByRole("button", { name: "Session" }));
    fireEvent.click(screen.getByRole("button", { name: "Save Rule & Accept" }));
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: "accept-session",
        trustScope: "pattern",
        rulePattern: "/outside/project/src/",
        ruleMode: "prefix",
      }),
    );
  });

  it("renders explicit non-file write choices without file trust controls", () => {
    const submit = vi.fn<(data: Omit<DecisionMessage, "type">) => void>();
    const request: ApprovalRequest = {
      kind: "write",
      id: "generate-image-1",
      filePath: "Generate 1 image?",
      writeOperation: "modify",
      detail: "Image generation consumes quota.",
      writeChoices: [
        { label: "Generate", value: "accept", isPrimary: true },
        { label: "Generate for Session", value: "accept-session" },
        { label: "Deny", value: "reject", isDanger: true },
      ],
    };

    render(
      <WriteCard
        request={request}
        submit={submit}
        followUpRef={{ current: "" }}
      />,
    );

    expect(
      screen.getByRole("heading", {
        name: "Approval required: Generate 1 image?",
      }),
    ).toBeTruthy();
    expect(screen.queryByText("modify")).toBeNull();
    expect(screen.queryByText("Auto Approval Rules")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Reveal diff in editor" }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Generate for Session" }),
    );
    expect(submit).toHaveBeenCalledWith({
      id: "generate-image-1",
      decision: "accept-session",
      followUp: undefined,
    });
  });
});
