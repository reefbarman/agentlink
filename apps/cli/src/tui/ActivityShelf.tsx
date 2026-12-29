import { Box, Text } from "ink";

import React from "react";
import type { StandaloneSessionProjection } from "../sessionProjection.js";
import { sanitizeTerminalText } from "./terminalText.js";
import { tuiTheme } from "./theme.js";

const LABEL_WIDTH = 13;

type ActivityDetail = string | (() => string);

export interface ActivityShelfItem {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly details: readonly ActivityDetail[];
  readonly attention?: boolean;
}

export function ActivityShelf({
  items,
  selectedIndex,
  expandedIds,
  focused,
  height,
  width = 80,
}: {
  readonly items: readonly ActivityShelfItem[];
  readonly selectedIndex: number;
  readonly expandedIds: readonly string[];
  readonly focused: boolean;
  readonly height: number;
  readonly width?: number;
}): React.JSX.Element | null {

  const selected = Math.min(Math.max(0, selectedIndex), items.length - 1);
  // The title rule is the only chrome row.
  const bodyRows = Math.max(1, height - 1);
  const expanded = new Set(expandedIds);
  const selectedItem = items[selected];
  const detailRows =
    height > 0 && selectedItem && expanded.has(selectedItem.id)
      ? Math.min(selectedItem.details.length, Math.max(0, bodyRows))
      : 0;
  const details = React.useMemo(
    () => boundedDetails(selectedItem?.details ?? [], detailRows),
    [selectedItem, detailRows],
  );
  if (items.length === 0 || height <= 0) return null;
  const visible = visibleActivityShelfItems(
    items,
    selected,
    Math.max(1, bodyRows - detailRows),
  );
  // The Context row is standing status, not live activity.
  const live = items.filter((item) => item.id !== "context").length;

  return (
    <Box
      flexDirection="column"
      width={width}
      height={height}
      flexShrink={0}
      overflow="hidden"
    >
      <ShelfRule
        width={width}
        focused={focused}
        title={`activity${live > 0 ? ` · ${live} live` : ""}${focused ? " · focused" : ""}`}
        hint="⏎ expand · ^t todos"
      />
      {visible.map(({ item, index }) => {
        const active = index === selected;
        const open = expanded.has(item.id);
        return (
          <Box key={item.id} flexDirection="column" flexShrink={0} paddingX={1}>
            <Box height={1} overflow="hidden">
              <Text wrap="truncate-end">
                <Text bold color={active ? tuiTheme.accent : tuiTheme.faint}>
                  {active ? "❯" : " "}
                </Text>
                <Text color={tuiTheme.faint}> {open ? "▾" : "▸"} </Text>
                <Text
                  bold={active}
                  color={
                    item.attention
                      ? tuiTheme.warn
                      : active
                        ? tuiTheme.text
                        : tuiTheme.muted
                  }
                >
                  {sanitizeTerminalText(item.label).padEnd(LABEL_WIDTH)}
                </Text>
                <Text color={active ? tuiTheme.muted : tuiTheme.faint}>
                  {sanitizeTerminalText(item.summary)}
                </Text>
              </Text>
            </Box>
            {open && active
              ? details.map((detail, detailIndex) => (
                  <Box
                    key={`${item.id}:${detailIndex}`}
                    height={1}
                    overflow="hidden"
                    paddingLeft={4}
                  >
                    <Text color={tuiTheme.faint} wrap="truncate-end">
                      {sanitizeTerminalText(detail)}
                    </Text>
                  </Box>
                ))
              : null}
          </Box>
        );
      })}
    </Box>
  );
}

/** `── activity · 4 live ───────── ⏎ expand · ^t todos ──` section rule. */
function ShelfRule({
  width,
  focused,
  title,
  hint,
}: {
  readonly width: number;
  readonly focused: boolean;
  readonly title: string;
  readonly hint: string;
}): React.JSX.Element {
  const lead = "── ";
  const tail = "──";
  const fixed = lead.length + title.length + 1;
  const showHint = width - fixed - (hint.length + 2 + tail.length) >= 3;
  const fill = Math.max(
    1,
    width - fixed - (showHint ? hint.length + 2 + tail.length : 0),
  );
  const line = focused ? tuiTheme.accent : tuiTheme.border;
  return (
    <Box height={1} flexShrink={0} overflow="hidden">
      <Text wrap="truncate-end">
        <Text color={line}>{lead}</Text>
        <Text bold={focused} color={focused ? tuiTheme.accent : tuiTheme.muted}>
          {title}
        </Text>
        <Text color={line}> {"─".repeat(fill)}</Text>
        {showHint ? (
          <>
            <Text color={tuiTheme.faint}> {hint} </Text>
            <Text color={line}>{tail}</Text>
          </>
        ) : null}
      </Text>
    </Box>
  );
}

export function buildActivityShelfItems(
  projection: StandaloneSessionProjection,
): readonly ActivityShelfItem[] {
  const usage = projection.usage;
  const execution = projection.execution;
  const activeTools = projection.tools.filter(
    (tool) => tool.status === "requested" || tool.status === "running",
  );
  const failedTools = projection.tools.filter(
    (tool) => tool.status === "failed",
  );
  const runningCommands = projection.commands.filter(
    (command) => command.state === "running",
  );
  const noteworthyCommands = projection.commands.filter((command) =>
    ["running", "failed", "interrupted"].includes(command.state),
  );
  const foregroundApproval = projection.pendingInteraction;
  const approvalCount =
    (foregroundApproval ? 1 : 0) + projection.backgroundApprovals.length;
  const activeAgents = projection.backgroundAgents.filter((agent) =>
    ["queued", "running", "awaiting_approval"].includes(agent.lifecycle),
  );
  const currentTodo = findCurrentTodo(projection.todos);
  const items: ActivityShelfItem[] = [];

  const condense = projection.condense;
  if (usage || condense) {
    const usageSummary = usage
      ? `${formatCount(usage.inputTokens)} in · ${formatCount(usage.outputTokens)} out`
      : undefined;
    items.push({
      id: "context",
      label: "Context",
      summary:
        condense?.status === "condensing"
          ? "Condensing history"
          : [
              usageSummary,
              condense?.status === "condensed"
                ? "condensed"
                : condense?.status === "failed"
                  ? "condensing failed"
                  : "",
            ]
              .filter(Boolean)
              .join(" · ") || "Condensing cancelled",
      details: [
        ...(usage
          ? [
              `Input ${formatCount(usage.inputTokens)} · output ${formatCount(usage.outputTokens)} · cache ${formatCount(usage.cacheReadTokens ?? 0)}`,
              usage.estimated
                ? "Provider usage is locally estimated"
                : "Provider usage reported",
            ]
          : []),
        ...(condense ? [formatCondense(condense)] : []),
      ],
      attention: condense?.status === "failed",
    });
  }

  if (
    projection.phase === "running" ||
    projection.phase === "cancelling" ||
    projection.phase === "failed" ||
    activeTools.length > 0 ||
    failedTools.length > 0
  ) {
    items.push({
      id: "work",
      label: "Active work",
      summary: `${projection.phase} · ${activeTools.length} active tools`,
      details: [
        execution
          ? `${execution.modelCalls} model calls · ${execution.toolCalls} tool calls · ${formatDuration(execution.elapsedMs)}`
          : "Execution accounting not available yet",
        ...projection.tools
          .slice(-4)
          .map(
            (tool) => () =>
              `${tool.status} ${tool.toolName}${tool.error ? `: ${tool.error}` : formatDisplayInput(tool.displayInput)}`,
          ),
      ],
      attention: failedTools.length > 0 || projection.phase === "failed",
    });
  }

  if (currentTodo) {
    items.push({
      id: "tasks",
      label: "TODO",
      summary: `${currentTodo.status === "in_progress" ? "●" : "○"} ${currentTodo.status === "in_progress" ? currentTodo.activeForm : currentTodo.content}`,
      details: flattenTodos(projection.todos),
    });
  }

  if (projection.queuedMessages.length > 0) {
    items.push({
      id: "queue",
      label: "Queue",
      summary: `${projection.queuedMessages.length} queued messages`,
      details: projection.queuedMessages.map(
        (message, index) => `${index + 1}. ${message}`,
      ),
    });
  }

  if (noteworthyCommands.length > 0) {
    items.push({
      id: "commands",
      label: "Commands",
      summary: `${runningCommands.length} running · ${noteworthyCommands.length} noteworthy`,
      details: noteworthyCommands
        .slice(-5)
        .map(
          (command) =>
            `${command.state} ${command.commandId.slice(0, 10)} · ${command.command}`,
        ),
      attention: noteworthyCommands.some((command) =>
        ["failed", "interrupted"].includes(command.state),
      ),
    });
  }

  if (projection.activeQuestion) {
    items.push({
      id: "questions",
      label: "Question",
      summary: projection.activeQuestion,
      details: [projection.activeQuestion],
      attention: true,
    });
  }

  if (approvalCount > 0) {
    items.push({
      id: "approvals",
      label: "Approvals",
      summary: `${approvalCount} awaiting review`,
      details: [
        ...(foregroundApproval
          ? [
              `foreground ${foregroundApproval.toolName} · ${foregroundApproval.summary}`,
            ]
          : []),
        ...projection.backgroundApprovals.map(
          (agent) =>
            `background ${agent.childSessionId.slice(0, 10)} · ${agent.approval?.summary ?? "Approval required"}`,
        ),
      ],
      attention: true,
    });
  }

  if (activeAgents.length > 0 || projection.backgroundApprovals.length > 0) {
    items.push({
      id: "agents",
      label: "Agents",
      summary: `${activeAgents.length} active`,
      details: activeAgents
        .slice(-5)
        .map(
          (agent) =>
            `${agent.lifecycle} ${agent.childSessionId.slice(0, 10)} · ${agent.task}${agent.currentTool ? ` · ${agent.currentTool}` : ""}`,
        ),
      attention: projection.backgroundApprovals.length > 0,
    });
  }

  return items;
}

export function visibleActivityShelfItems(
  items: readonly ActivityShelfItem[],
  selectedIndex: number,
  rowLimit: number,
): readonly { readonly item: ActivityShelfItem; readonly index: number }[] {
  const count = Math.max(1, rowLimit);
  const selected = Math.min(
    Math.max(0, selectedIndex),
    Math.max(0, items.length - 1),
  );
  const start = Math.min(
    Math.max(0, selected - Math.floor(count / 2)),
    Math.max(0, items.length - count),
  );
  return items.slice(start, start + count).map((item, offset) => ({
    item,
    index: start + offset,
  }));
}

function findCurrentTodo(
  todos: StandaloneSessionProjection["todos"],
): StandaloneSessionProjection["todos"][number] | undefined {
  for (const todo of todos) {
    if (todo.status === "in_progress") return todo;
    const child = findCurrentTodo(todo.children ?? []);
    if (child) return child;
  }
  for (const todo of todos) {
    if (todo.status === "pending") return todo;
    const child = findCurrentTodo(todo.children ?? []);
    if (child) return child;
  }
  return undefined;
}

function flattenTodos(
  todos: StandaloneSessionProjection["todos"],
  depth = 0,
): readonly string[] {
  return todos.flatMap((todo) => [
    `${"  ".repeat(depth)}${todo.status === "completed" ? "✓" : todo.status === "in_progress" ? "●" : "○"} ${todo.status === "in_progress" ? todo.activeForm : todo.content}`,
    ...flattenTodos(todo.children ?? [], depth + 1),
  ]);
}

function boundedDetails(
  details: readonly ActivityDetail[],
  rowLimit: number,
): readonly string[] {
  if (rowLimit <= 0) return [];
  const truncated = details.length > rowLimit;
  if (truncated && rowLimit === 1) return [`… ${details.length} details`];
  const visible = details
    .slice(0, truncated ? rowLimit - 1 : rowLimit)
    .map((detail) => (typeof detail === "string" ? detail : detail()));
  if (truncated) visible.push(`… ${details.length - visible.length} more`);
  return visible;
}

function formatCondense(
  condense: NonNullable<StandaloneSessionProjection["condense"]>,
): string {
  const why =
    condense.trigger === "manual"
      ? "on request (/condense)"
      : condense.trigger === "context_too_long"
        ? "after the model rejected the request as too long"
        : "before the request, near the context limit";
  if (condense.status === "condensing") return `Summarising history ${why}`;
  if (condense.status === "condensed") {
    return `History summarised ${why}${condense.message ? `: ${condense.message}` : ""}`;
  }
  if (condense.status === "cancelled") return `Condensing cancelled ${why}`;
  return `Condensing failed ${why}${condense.message ? `: ${condense.message}` : ""}`;
}

const formatCount = new Intl.NumberFormat("en", { notation: "compact" }).format;

function formatDuration(milliseconds: number): string {
  if (milliseconds < 1_000) return `${milliseconds}ms`;
  return `${Math.round(milliseconds / 1_000)}s`;
}

function formatDisplayInput(value: unknown): string {
  if (value === undefined) return "";
  try {
    const text = JSON.stringify(value);
    return text ? ` · ${text.slice(0, 160)}` : "";
  } catch {
    return "";
  }
}
