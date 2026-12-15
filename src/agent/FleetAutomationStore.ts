import * as fs from "fs/promises";
import * as path from "path";
import { randomUUID } from "crypto";
import type {
  FleetWorkflowOutcome,
  FleetWorkflowRequest,
} from "./FleetWorkflows.js";
import type { FleetAutomationScheduleInput } from "./fleetAutomationLifecycle.js";

export interface FleetAutomation {
  id: string;
  name: string;
  workflow: FleetWorkflowRequest;
  enabled: boolean;
  ownerSessionId?: string;
  wakeOnResult?: boolean;
  everyMs?: number;
  eventType?: string;
  nextRunAt?: number;
  lastRunAt?: number;
  failureCount?: number;
  lastError?: string;
}

export interface FleetAutomationRun {
  id: string;
  automationId: string;
  startedAt: number;
  completedAt: number;
  status: "completed" | "failed" | "skipped_reentrant";
  error?: string;
  workflowId?: string;
}

export class FleetAutomationStore {
  private automations: FleetAutomation[] = [];
  private historyEntries: FleetAutomationRun[] = [];
  private readonly activeRuns = new Set<string>();

  constructor(
    private readonly filePath: string,
    private readonly launch: (
      workflow: FleetWorkflowRequest,
      ownerSessionId?: string,
    ) => Promise<{ workflowId: string } | void>,
    private readonly now: () => number = () => Date.now(),
    private readonly supervisor?: {
      available(id: string): boolean;
      collect(
        id: string,
        kind: FleetWorkflowRequest["kind"],
      ): Promise<FleetWorkflowOutcome>;
      followUp(
        item: FleetAutomation,
        run: FleetAutomationRun,
        outcome: FleetWorkflowOutcome | undefined,
        current: () => boolean,
      ): Promise<void>;
    },
  ) {}

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(
        await fs.readFile(this.filePath, "utf8"),
      ) as unknown;
      if (Array.isArray(parsed)) {
        this.automations = parsed.filter(isFleetAutomation);
        this.historyEntries = [];
      } else if (parsed && typeof parsed === "object") {
        const state = parsed as { automations?: unknown; history?: unknown };
        this.automations = Array.isArray(state.automations)
          ? state.automations.filter(isFleetAutomation)
          : [];
        this.historyEntries = Array.isArray(state.history)
          ? state.history.filter(isFleetAutomationRun)
          : [];
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.automations = [];
    }
  }

  list(): FleetAutomation[] {
    return structuredClone(this.automations);
  }

  history(automationId?: string): FleetAutomationRun[] {
    return structuredClone(
      automationId
        ? this.historyEntries.filter(
            (entry) => entry.automationId === automationId,
          )
        : this.historyEntries,
    );
  }

  async setEnabled(id: string, enabled: boolean): Promise<FleetAutomation> {
    const automation = this.automations.find((item) => item.id === id);
    if (!automation) throw new Error(`Automation not found: ${id}`);
    automation.enabled = enabled;
    if (enabled && automation.everyMs) {
      automation.nextRunAt = this.now() + automation.everyMs;
    }
    await this.save();
    return structuredClone(automation);
  }

  async remove(id: string): Promise<boolean> {
    const before = this.automations.length;
    this.automations = this.automations.filter((item) => item.id !== id);
    if (this.automations.length === before) return false;
    await this.save();
    return true;
  }

  async schedule(
    input: FleetAutomationScheduleInput,
  ): Promise<FleetAutomation> {
    if (!input.everyMs && !input.eventType) {
      throw new Error("Automation requires everyMs or eventType");
    }
    const automation: FleetAutomation = {
      id: randomUUID(),
      name: input.name,
      ownerSessionId: input.ownerSessionId,
      wakeOnResult: input.wakeOnResult,
      workflow: input.workflow,
      enabled: true,
      everyMs: input.everyMs,
      eventType: input.eventType,
      nextRunAt: input.everyMs ? this.now() + input.everyMs : undefined,
    };
    this.automations.push(automation);
    await this.save();
    return structuredClone(automation);
  }

  async runDue(): Promise<string[]> {
    const now = this.now();
    const due = this.automations.filter(
      (item) =>
        this.runnable(item) &&
        !this.activeRuns.has(item.id) &&
        item.nextRunAt !== undefined &&
        item.nextRunAt <= now,
    );
    await Promise.all(due.map((item) => this.runAutomation(item)));
    return due.map((item) => item.id);
  }

  async trigger(eventType: string): Promise<string[]> {
    const matches = this.automations.filter(
      (item) => this.runnable(item) && item.eventType === eventType,
    );
    await Promise.all(matches.map((item) => this.runAutomation(item)));
    return matches.map((item) => item.id);
  }

  private runnable(item: FleetAutomation): boolean {
    return (
      item.enabled &&
      (!item.wakeOnResult ||
        Boolean(
          item.ownerSessionId &&
          this.supervisor?.available(item.ownerSessionId),
        ))
    );
  }

  private async runAutomation(item: FleetAutomation): Promise<void> {
    const startedAt = this.now();
    if (this.activeRuns.has(item.id)) {
      this.recordRun({
        id: randomUUID(),
        automationId: item.id,
        startedAt,
        completedAt: startedAt,
        status: "skipped_reentrant",
      });
      await this.save();
      return;
    }
    this.activeRuns.add(item.id);
    try {
      const run: FleetAutomationRun = {
        id: randomUUID(),
        automationId: item.id,
        startedAt,
        completedAt: startedAt,
        status: "completed",
      };
      const outcome = await this.execute(item, run);
      run.completedAt = this.now();
      this.recordRun(run);
      await this.save();
      // Keep the reentrancy guard through the decision turn, including events
      // caused by the coordinator's own follow-up work.
      const current = () =>
        this.automations.includes(item) && this.runnable(item);
      if (item.wakeOnResult && current()) {
        await this.supervisor?.followUp(item, run, outcome, current);
      }
    } finally {
      this.activeRuns.delete(item.id);
    }
  }

  private async execute(
    item: FleetAutomation,
    run: FleetAutomationRun,
  ): Promise<FleetWorkflowOutcome | undefined> {
    try {
      const launched = await this.launch(
        item.workflow,
        item.wakeOnResult ? item.ownerSessionId : undefined,
      );
      run.workflowId = launched?.workflowId;
      const outcome =
        item.wakeOnResult && launched
          ? await this.supervisor?.collect(
              launched.workflowId,
              item.workflow.kind,
            )
          : undefined;
      item.lastRunAt = this.now();
      item.failureCount = 0;
      item.lastError = undefined;
      item.nextRunAt = item.everyMs ? this.now() + item.everyMs : undefined;
      return outcome;
    } catch (error) {
      item.failureCount = (item.failureCount ?? 0) + 1;
      item.lastError = error instanceof Error ? error.message : String(error);
      const backoffMs = Math.min(
        60 * 60 * 1000,
        30_000 * 2 ** Math.min(10, item.failureCount - 1),
      );
      item.nextRunAt = this.now() + backoffMs;
      run.status = "failed";
      run.error = item.lastError;
      return undefined;
    }
  }

  private recordRun(run: FleetAutomationRun): void {
    this.historyEntries = [...this.historyEntries.slice(-499), run];
  }

  private saving = Promise.resolve();

  private save(): Promise<void> {
    const write = this.saving.then(() => this.writeSnapshot());
    this.saving = write.catch(() => {});
    return write;
  }

  private async writeSnapshot(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const temp = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    await fs.writeFile(
      temp,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          automations: this.automations,
          history: this.historyEntries,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    await fs.rename(temp, this.filePath);
  }
}

function isFleetAutomationRun(value: unknown): value is FleetAutomationRun {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<FleetAutomationRun>;
  return (
    typeof item.id === "string" &&
    typeof item.automationId === "string" &&
    typeof item.startedAt === "number" &&
    typeof item.completedAt === "number" &&
    typeof item.status === "string"
  );
}

function isFleetAutomation(value: unknown): value is FleetAutomation {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<FleetAutomation>;
  return (
    typeof item.id === "string" &&
    typeof item.name === "string" &&
    typeof item.enabled === "boolean" &&
    Boolean(item.workflow && typeof item.workflow.kind === "string")
  );
}
