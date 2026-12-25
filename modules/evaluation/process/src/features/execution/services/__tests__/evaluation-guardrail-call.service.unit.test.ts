/**
 * @vitest-environment node
 * @see modules/evaluation/specs/guardrail-api.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace, TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { EvaluationGuardrailCallService } from "../evaluation-guardrail-call.service.ts";

const PRINCIPAL = { type: "apiKey", id: "key-1" } as const;
const PROTECTIONS = { canSeeCapturedInput: false, canSeeCapturedOutput: true, canSeeCosts: false };

const turn = ({ id, startedAt }: { id: string; startedAt: number }): Trace => ({
  trace_id: id,
  project_id: "project-1",
  metadata: { thread_id: "th_41c9" },
  timestamps: { started_at: startedAt, inserted_at: startedAt, updated_at: startedAt },
  output: { value: `answer ${id}` },
  spans: [],
});

function serviceOver(traces: Trace[]) {
  const reads: Parameters<TraceApi["readThreadsTraces"]>[0][] = [];
  const principals: unknown[] = [];
  const service = EvaluationGuardrailCallService.create({
    flag: { isOn: async () => true },
    traces: createApiFixture<TraceApi>({
      resolveApiKeyProtections: async ({ principal }) => {
        principals.push(principal);
        return PROTECTIONS;
      },
      readThreadsTraces: async (input) => {
        reads.push(input);
        return traces;
      },
      renderThreadTranscript: async () => "the transcript",
      renderTraceMessages: async ({ trace, side }) =>
        trace.trace_id === "from-spans"
          ? JSON.stringify([
              side === "input"
                ? { role: "user", content: "can I return it?" }
                : { role: "assistant", content: "yes" },
            ])
          : null,
    }),
  });
  const read = () =>
    service.readConversation({
      projectId: "project-1",
      threadId: "th_41c9",
      settings: {},
      principal: PRINCIPAL,
    });
  return { read, reads, principals };
}

describe("EvaluationGuardrailCallService.readConversation", () => {
  describe("given a thread no trace carries yet", () => {
    /** @scenario "A thread with no stored traces reads as an empty conversation" */
    it("answers an empty transcript and no turns", async () => {
      await expect(serviceOver([]).read()).resolves.toEqual({ transcript: "", turns: [] });
    });
  });

  describe("given a thread with two stored traces", () => {
    /** @scenario "Turns are read oldest first with the key's own protections" */
    it("reads them with what the key may see and answers the turns in order", async () => {
      const { read, reads, principals } = serviceOver([
        turn({ id: "second", startedAt: 2_000 }),
        turn({ id: "first", startedAt: 1_000 }),
      ]);

      await expect(read()).resolves.toEqual({
        transcript: "the transcript",
        turns: [{ output: "answer first" }, { output: "answer second" }],
      });
      expect(principals).toEqual([PRINCIPAL]);
      expect(reads).toHaveLength(1);
      expect(reads[0]).toMatchObject({ threadIds: ["th_41c9"], protections: PROTECTIONS });
    });
  });

  describe("given a trace whose text is only in its model span", () => {
    /** @scenario "A turn with no captured text reads its model span's messages" */
    it("answers the messages as the turn", async () => {
      const { output: _none, ...bare } = turn({ id: "from-spans", startedAt: 1_000 });

      await expect(serviceOver([bare]).read()).resolves.toMatchObject({
        turns: [{ input: "can I return it?", output: "yes" }],
      });
    });
  });
});
