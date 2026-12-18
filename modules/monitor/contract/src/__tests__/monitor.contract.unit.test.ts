import { describe, expect, it } from "vitest";

import { monitorQueryStatementSchema } from "../monitor-query.ts";
import {
  monitorMappingsInputSchema,
  monitorReplicationInputSchema,
  monitorSchema,
} from "../monitor.ts";

describe("Monitor contract", () => {
  it("normalises legacy empty mappings", () => {
    expect(monitorMappingsInputSchema.parse({})).toEqual({
      mapping: {},
      expansions: [],
    });
  });

  it("parses portable monitor values", () => {
    const monitor = monitorSchema.parse({
      id: "monitor_1",
      projectId: "project_1",
      experimentId: null,
      evaluatorId: "evaluator_1",
      checkType: "hallucination",
      name: "Hallucination",
      slug: "hallucination-1",
      executionMode: "ON_MESSAGE",
      enabled: true,
      preconditions: {},
      parameters: {},
      mappings: { mapping: {}, expansions: [] },
      sample: 1,
      level: "trace",
      threadIdleTimeout: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    expect(monitor.projectId).toBe("project_1");
  });

  it("parses a portable monitor replication command", () => {
    expect(
      monitorReplicationInputSchema.parse({
        sourceMonitorId: "monitor_1",
        sourceProjectId: "project_1",
        targetProjectId: "project_2",
        evaluatorId: null,
      }),
    ).toMatchObject({ targetProjectId: "project_2" });
  });
});

describe("monitorQueryStatementSchema", () => {
  /** @scenario "An empty or overlong query is refused in plain words" */
  it("refuses an empty or overlong query in plain words", () => {
    const messageOf = (query: string) =>
      monitorQueryStatementSchema.safeParse(query).error?.issues[0]?.message;

    expect(messageOf("   ")).toBe("Write a query.");
    expect(messageOf(`SELECT TraceId FROM traces WHERE ${"x".repeat(20_000)}`)).toBe(
      "A query can be at most 20,000 characters. Shorten it and save again.",
    );
    expect(monitorQueryStatementSchema.validate("SELECT TraceId FROM traces")).toBe(true);
  });
});
