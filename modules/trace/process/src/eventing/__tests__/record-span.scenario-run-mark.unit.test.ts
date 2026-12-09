/**
 * ADR-228: a span carries a scenario run's mark only when that run's own key sent it, and never
 * because a sender wrote one. Spec: modules/trace/specs/scenario-run-own-trace-content.feature
 */
import { createTenantId, type Command } from "@langwatch/eventing";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import {
  RECORD_SPAN_COMMAND_TYPE,
  SCENARIO_RUN_MARK_ATTRIBUTE,
  type RecordSpanCommandData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { EventingRecordSpanAdapter } from "../record-span.commands.ts";

const TRACE = "0af7651916cd43dd8448eb211c80319c";

const asAttributes = (attributes: Record<string, string>) =>
  Object.entries(attributes).map(([key, value]) => ({ key, value: { stringValue: value } }));

function span(attributes: Record<string, string>): OtlpSpan {
  return {
    traceId: TRACE,
    spanId: "span-1",
    name: "agent call",
    kind: 1,
    startTimeUnixNano: { low: 0, high: 0 },
    endTimeUnixNano: { low: 0, high: 0 },
    attributes: asAttributes(attributes),
    events: [],
    links: [],
    status: { message: null, code: null },
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

function commandFor({
  sent,
  resource = {},
  scenarioRunMark,
}: {
  sent: OtlpSpan;
  resource?: Record<string, string>;
  scenarioRunMark?: string;
}): Command<RecordSpanCommandData> {
  return {
    tenantId: createTenantId("project-1"),
    aggregateId: sent.traceId,
    type: RECORD_SPAN_COMMAND_TYPE,
    data: {
      tenantId: "project-1",
      span: sent,
      resource: { attributes: asAttributes(resource) },
      instrumentationScope: null,
      occurredAt: Date.now(),
      ...(scenarioRunMark === undefined ? {} : { scenarioRunMark }),
    },
  };
}

const adapter = EventingRecordSpanAdapter.create({
  piiRedaction: { redact: async () => undefined },
  costEnrichment: { enrich: async () => undefined },
  tokenEstimation: { estimate: async () => undefined },
  contentDrop: { drop: async () => ({ droppedCount: 0, droppedCategories: [] }) },
});

async function recorded(command: Command<RecordSpanCommandData>) {
  const [event] = await adapter.handle(command);
  if (!event) throw new Error("the span was refused");
  const valuesOf = (attributes: OtlpSpan["attributes"], key: string) =>
    attributes.filter((attribute) => attribute.key === key).map((a) => a.value.stringValue);
  return {
    marks: valuesOf(event.data.span.attributes, SCENARIO_RUN_MARK_ATTRIBUTE),
    resourceMarks: valuesOf(event.data.resource?.attributes ?? [], SCENARIO_RUN_MARK_ATTRIBUTE),
    runIds: valuesOf(event.data.span.attributes, "scenario.run_id"),
  };
}

describe("EventingRecordSpanAdapter and the scenario run mark", () => {
  describe("when a scenario run's own key sent the span", () => {
    /** @scenario "A span a scenario run's own key sends carries that run's mark" */
    it("marks the span with that run", async () => {
      const { marks } = await recorded(
        commandFor({ sent: span({}), scenarioRunMark: "scenariorun_1" }),
      );

      expect(marks).toEqual(["scenariorun_1"]);
    });

    it("keeps only the key's run when the sender also wrote a mark of its own", async () => {
      const { marks } = await recorded(
        commandFor({
          sent: span({ [SCENARIO_RUN_MARK_ATTRIBUTE]: "scenariorun_2" }),
          scenarioRunMark: "scenariorun_1",
        }),
      );

      expect(marks).toEqual(["scenariorun_1"]);
    });
  });

  describe("when any other key sent the span", () => {
    /** @scenario "A mark a sender writes itself is stripped at ingest" */
    it("strips a mark the sender wrote on the span or its resource", async () => {
      const { marks, resourceMarks } = await recorded(
        commandFor({
          sent: span({ [SCENARIO_RUN_MARK_ATTRIBUTE]: "scenariorun_1" }),
          resource: { [SCENARIO_RUN_MARK_ATTRIBUTE]: "scenariorun_1" },
        }),
      );

      expect(marks).toEqual([]);
      expect(resourceMarks).toEqual([]);
    });

    it("leaves the sender's own scenario.run_id as it wrote it, and marks nothing", async () => {
      const { marks, runIds } = await recorded(
        commandFor({ sent: span({ "scenario.run_id": "scenariorun_1" }) }),
      );

      expect(runIds).toEqual(["scenariorun_1"]);
      expect(marks).toEqual([]);
    });
  });
});
