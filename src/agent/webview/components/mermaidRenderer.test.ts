// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { renderMermaid } from "./mermaidRenderer";

// These render with the real library, so an update that changes its defaults
// fails here instead of only looking wrong in the chat.
describe("renderMermaid", () => {
  it("lays Gantt charts out at a width that stays readable in the chat", async () => {
    const svg = await renderMermaid(
      "gantt\n  dateFormat YYYY-MM-DD\n  section Build\n  Design :a1, 2026-01-01, 10d",
      "gantt-test",
    );

    expect(svg).toMatch(/viewBox="0 0 640 /);
  });

  it("uses dark backgrounds for edge labels and table rows", async () => {
    const flowchart = await renderMermaid(
      "flowchart TD\n  A -->|yes| B",
      "flowchart-test",
    );
    const table = await renderMermaid(
      "erDiagram\n  CUSTOMER {\n    string name\n    string email\n  }",
      "table-test",
    );

    expect(flowchart).toContain("#1e3a36");
    expect(flowchart).not.toMatch(/#f4f4f4/i);
    expect(table).toContain("#1e3a36");
    expect(table).not.toMatch(/#fff(?:fff)?\b/i);
  });
});
