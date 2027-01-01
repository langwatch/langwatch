import type { GuardrailConversationInput } from "@langwatch/evaluation-contract";
/**
 * @vitest-environment node
 * @see modules/evaluation/specs/guardrail-api.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Protections, Trace, TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { INTERNAL_PROTECTIONS } from "../../../../rules/evaluation-read-protections.rules.ts";
import { EvaluationGuardrailCallService } from "../evaluation-guardrail-call.service.ts";

const PRINCIPAL = { type: "apiKey", id: "key-1" } as const;
/** A key that sees all captured content and no costs. */
const PROTECTIONS: Protections = { ...INTERNAL_PROTECTIONS, canSeeCosts: false };
const TOOLS_HIDDEN: Protections = {
  ...PROTECTIONS,
  contentCategories: {
    input: { canSee: true, restrictVisibleTo: null },
    output: { canSee: true, restrictVisibleTo: null },
    system: { canSee: true, restrictVisibleTo: null },
    tools: { canSee: false, restrictVisibleTo: null },
  },
};
const TOOL_RESULT = "balance 4200";

const turn = ({ id, startedAt }: { id: string; startedAt: number }): Trace => ({
  trace_id: id,
  project_id: "project-1",
  metadata: { thread_id: "th_41c9" },
  timestamps: { started_at: startedAt, inserted_at: startedAt, updated_at: startedAt },
  output: { value: `answer ${id}` },
  spans: [],
});

/** A stored turn as a trace read answers it: the tool result only to a reader who may see it. */
const toolTurnFor = ({ contentCategories }: Protections): Trace => ({
  ...turn({ id: "tool-turn", startedAt: 1_000 }),
  input: { value: "what is my balance?" },
  output: { value: contentCategories?.tools?.canSee === false ? "[REDACTED]" : TOOL_RESULT },
});

/** A turn whose texts all readers see; its tool step only a reader who may see tool calls. */
const toolStepTurnFor = ({ contentCategories }: Protections): Trace => ({
  ...turn({ id: "tool-step-turn", startedAt: 1_000 }),
  spans:
    contentCategories?.tools?.canSee === false
      ? []
      : [
          {
            span_id: "lookup",
            trace_id: "tool-step-turn",
            type: "tool",
            name: "lookup",
            output: { type: "text", value: TOOL_RESULT },
            timestamps: { started_at: 1_000, finished_at: 1_100 },
          },
        ],
});

function serviceOver(
  traces: Trace[] | ((protections: Protections) => Trace[]),
  protections: Protections = PROTECTIONS,
) {
  const reads: Parameters<TraceApi["readThreadsTraces"]>[0][] = [];
  const principals: unknown[] = [];
  const service = EvaluationGuardrailCallService.create({
    evaluators: createApiFixture(),
    blockFlag: { isOn: async () => true },
    editorFlag: { isOn: async () => true },
    traces: createApiFixture<TraceApi>({
      resolveApiKeyProtections: async ({ principal }) => {
        principals.push(principal);
        return protections;
      },
      readThreadsTraces: async (input) => {
        reads.push(input);
        return typeof traces === "function" ? traces(input.protections as Protections) : traces;
      },
      renderThreadTranscript: async ({ traces: shown }) =>
        typeof traces === "function" ? JSON.stringify(shown) : "the transcript",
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
  const read = (form: GuardrailConversationInput["reads"] = "transcript") =>
    service.readConversation({
      reads: form,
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
      await expect(serviceOver([]).read()).resolves.toEqual({
        kind: "read",
        transcript: "",
        turns: [],
      });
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
        kind: "read",
        transcript: "the transcript",
        turns: [{ output: "answer first" }, { output: "answer second" }],
      });
      expect(principals).toEqual([PRINCIPAL]);
      expect(reads).toHaveLength(1);
      expect(reads[0]).toMatchObject({ threadIds: ["th_41c9"], protections: PROTECTIONS });
    });
  });

  describe("given a key that may not see tool calls", () => {
    /** @scenario "A conversation with content the key may not see is not read for a judge" */
    it("answers hidden, with nothing of the thread, when a tool result is in it", async () => {
      const read = (protections: Protections) =>
        serviceOver((reader) => [toolTurnFor(reader)], protections).read();

      await expect(read(TOOLS_HIDDEN)).resolves.toEqual({ kind: "hidden" });
      expect(JSON.stringify(await read(PROTECTIONS))).toContain(TOOL_RESULT);
    });

    /** @scenario "A hidden tool step does not refuse an evaluator that reads only the turns" */
    it("answers the turns when only the transcript holds the hidden step", async () => {
      const { read } = serviceOver((reader) => [toolStepTurnFor(reader)], TOOLS_HIDDEN);

      await expect(read("turns")).resolves.toMatchObject({
        kind: "read",
        turns: [{ output: "answer tool-step-turn" }],
      });
      await expect(read("transcript")).resolves.toEqual({ kind: "hidden" });
    });

    /** @scenario "A turn stored between the two reads is not taken for hidden content" */
    it("answers the conversation when a turn arrives between the two reads", async () => {
      const first = turn({ id: "first", startedAt: 1_000 });
      const second = turn({ id: "second", startedAt: 2_000 });
      const answers = [[first], [first, second]];
      const { read, reads } = serviceOver(() => answers.shift() ?? [first, second], TOOLS_HIDDEN);

      await expect(read()).resolves.toMatchObject({
        kind: "read",
        turns: [{ output: "answer first" }, { output: "answer second" }],
      });
      expect(reads).toHaveLength(4);
    });

    /** @scenario "A key that may not see tool calls still reads a thread without any" */
    it("answers the conversation when nothing in it is hidden", async () => {
      const { read } = serviceOver([turn({ id: "plain", startedAt: 1_000 })], TOOLS_HIDDEN);

      await expect(read()).resolves.toMatchObject({
        kind: "read",
        turns: [{ output: "answer plain" }],
      });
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
