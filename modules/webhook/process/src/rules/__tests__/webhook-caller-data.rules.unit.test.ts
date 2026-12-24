import type { JsonValue } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import {
  clearEndpointCallerData,
  clearRequestCallerData,
  idsNamedInAnswers,
} from "../webhook-caller-data.rules.ts";

const erased = {
  projectId: "project-1",
  traceIds: new Set(["trace-erased"]),
  gatewayRequestIds: new Set(["request-voice"]),
};

const ocsfEnvelope = (langwatch: Record<string, string>) => ({
  id: "evt_1",
  type: "ocsf.event",
  data: {
    class_uid: 6003,
    actor: { user: { uid: "person-1", email_addr: "person@example.com" } },
    unmapped: { langwatch: { ...langwatch, end_user_uid: "person-1", cost_usd: 0.4 } },
  },
});
const clearedOcsfEnvelope = (langwatch: Record<string, string>) => ({
  ...ocsfEnvelope(langwatch),
  data: { class_uid: 6003, actor: {}, unmapped: { langwatch: { ...langwatch, cost_usd: 0.4 } } },
});

describe("clearEndpointCallerData", () => {
  describe("given a governance event of an erased trace", () => {
    it("clears its users and keeps its ids and cost", () => {
      const named = { trace_id: "trace-erased", project_id: "project-1" };
      expect(
        clearEndpointCallerData({ persisted: { envelopes: [ocsfEnvelope(named)] }, erased }),
      ).toEqual({ envelopes: [clearedOcsfEnvelope(named)] });
    });

    it("clears one that names no project, and leaves one of another project", () => {
      const unnamed = { trace_id: "trace-erased" };
      const elsewhere = { trace_id: "trace-erased", project_id: "project-2" };
      expect(
        clearEndpointCallerData({
          persisted: {
            pending: [{ envelope: ocsfEnvelope(unnamed) }, { envelope: ocsfEnvelope(elsewhere) }],
          },
          erased,
        }),
      ).toEqual({
        pending: [
          { envelope: clearedOcsfEnvelope(unnamed) },
          { envelope: ocsfEnvelope(elsewhere) },
        ],
      });
    });
  });

  describe("given a spend envelope whose own trace id is empty", () => {
    it("clears it by its request", () => {
      const data = { project_id: "project-1", gateway_request_id: "request-voice", trace_id: "" };
      expect(
        clearEndpointCallerData({
          persisted: {
            envelopes: [
              { data: { ...data, end_user_id: "person-1", labels: ["a"], metadata: {} } },
            ],
          },
          erased,
        }),
      ).toEqual({
        envelopes: [{ data: { ...data, end_user_id: null, labels: [], metadata: {} } }],
      });
    });
  });

  describe("given rows with nothing to clear", () => {
    it("answers the same value, so the row is not written again", () => {
      const named = { trace_id: "trace-erased" };
      const rows: JsonValue[] = [
        { envelopes: [clearedOcsfEnvelope(named)] },
        { pending: [] },
        { lastRunMs: 1 },
        { envelopes: [{ data: { trace_id: "trace-kept", end_user_id: "person-1" } }] },
      ];
      for (const persisted of rows) {
        expect(clearEndpointCallerData({ persisted, erased })).toBe(persisted);
      }
    });
  });
});

describe("idsNamedInAnswers", () => {
  describe("given a short custom trace id", () => {
    it("searches for long trace ids and every request id, never for the short one", () => {
      expect(
        idsNamedInAnswers({
          traceIds: ["order-12", "fifteen-chars-x", "sixteen-chars-xx"],
          gatewayRequestIds: ["req-1"],
        }),
      ).toEqual(["sixteen-chars-xx", "req-1"]);
    });
  });
});

describe("clearRequestCallerData", () => {
  describe("given an outcome waiting for its admission", () => {
    it("clears the attribution it waits with", () => {
      const attribution = { trace_id: "trace-erased", principal_user_id: "owner-1" };
      const caller = { end_user_id: "person-1", labels: ["a"], metadata: '{"user":"person-1"}' };
      const none = { end_user_id: "", labels: [], metadata: "" };
      const state = (held: { [key: string]: JsonValue }) => ({
        attribution: null,
        pendingOutcome: { cost_nano_usd: 7, attribution: { ...attribution, ...held } },
      });

      expect(clearRequestCallerData(state(caller))).toEqual(state(none));
      const cleared = state(none);
      expect(clearRequestCallerData(cleared)).toBe(cleared);
    });
  });
});
