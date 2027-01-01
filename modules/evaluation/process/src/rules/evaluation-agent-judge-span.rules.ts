/**
 * The spans one agent judge run leaves in the judged trace, pure: one for the run and one under it
 * for each step, marked as an evaluation's so none of them is judged (ADR-293).
 * @see modules/evaluation/specs/online-evaluation-agent-judge.feature
 */
import type { JudgeStep } from "@langwatch/model-provider-contract";
import {
  AGENT_JUDGE_SCOPE_NAME,
  DEFAULT_PII_REDACTION_LEVEL,
  RESERVED_CAUSALITY_DEPTH,
  type RecordSpanCommandData,
} from "@langwatch/trace-contract";

/** What a step's span calls a tool the run does not have: its name is the model's own text. */
const UNKNOWN_TOOL = "unknown tool";
const NANOS_PER_MS = 1_000_000n;

/** One tool call of a run: the size of its arguments and of its answer, never their text. */
export type JudgeSpanCall = Readonly<{
  tool: string;
  argumentCharacters: number;
  answerCharacters: number;
}>;

export type AgentJudgeSpansInput = Readonly<{
  projectId: string;
  /** The judged trace and its root span. */
  parent: Readonly<{ traceId: string; parentSpanId: string }>;
  /** How many evaluations deep the judged trace is already. */
  depth: number;
  monitorId: string;
  model: string;
  outcome: string;
  steps: readonly JudgeStep[];
  calls: ReadonlyMap<string, JudgeSpanCall>;
  /** The names of the tools the judge was offered, the only ones a span repeats. */
  offered: ReadonlySet<string>;
  startedAt: number;
  endedAt: number;
  /** A new span id, 16 hex characters. */
  newSpanId: () => string;
}>;

type Attribute = { key: string; value: { stringValue: string } | { intValue: number } };

const text = (key: string, stringValue: string): Attribute => ({ key, value: { stringValue } });
const count = (key: string, intValue: number): Attribute => ({ key, value: { intValue } });
const nanosOf = (ms: number): string => String(BigInt(Math.round(ms)) * NANOS_PER_MS);

type StepCalls = Readonly<{ step: JudgeStep }> & Pick<AgentJudgeSpansInput, "calls" | "offered">;

const toolNamesOf = ({ step, offered }: Omit<StepCalls, "calls">): string[] =>
  step.toolCalls.map(({ name }) => (offered.has(name) ? name : UNKNOWN_TOOL));

/** A step's calls as its span holds them: neither the arguments nor the answer is among them. */
function callsAttributeOf({ step, calls, offered }: StepCalls): string {
  const names = toolNamesOf({ step, offered });
  return JSON.stringify(
    step.toolCalls.map(({ id }, at) => {
      const call = calls.get(id);
      return {
        tool: names[at],
        id,
        argument_characters: call?.argumentCharacters ?? 0,
        answer_characters: call?.answerCharacters ?? 0,
      };
    }),
  );
}

/** The run's span, then one for each step. A step's cost is in the spend ledger, not here. */
export function agentJudgeSpansOf(input: AgentJudgeSpansInput): RecordSpanCommandData[] {
  const { projectId, parent, depth, steps, calls, offered } = input;
  const runSpanId = input.newSpanId();
  const marks = [
    text("langwatch.origin", "evaluation"),
    count(RESERVED_CAUSALITY_DEPTH, depth + 1),
    text("langwatch.evaluation.monitor_id", input.monitorId),
  ];
  const spanOf = (span: {
    spanId: string;
    parentSpanId: string;
    name: string;
    startedAt: number;
    endedAt: number;
    attributes: Attribute[];
  }): RecordSpanCommandData => ({
    tenantId: projectId,
    span: {
      traceId: parent.traceId,
      spanId: span.spanId,
      traceState: null,
      parentSpanId: span.parentSpanId,
      name: span.name,
      kind: 1,
      startTimeUnixNano: nanosOf(span.startedAt),
      endTimeUnixNano: nanosOf(span.endedAt),
      attributes: [...marks, ...span.attributes],
      events: [],
      links: [],
      status: { code: 1 },
      droppedAttributesCount: 0,
      droppedEventsCount: 0,
      droppedLinksCount: 0,
    },
    resource: {
      attributes: [
        text("langwatch.origin.source", "platform"),
        text("service.name", "langwatch-evaluations"),
      ],
    },
    instrumentationScope: { name: AGENT_JUDGE_SCOPE_NAME, version: null },
    piiRedactionLevel: DEFAULT_PII_REDACTION_LEVEL,
    occurredAt: input.endedAt,
    unbilled: true,
  });
  return [
    spanOf({
      spanId: runSpanId,
      parentSpanId: parent.parentSpanId,
      name: "Agent judge",
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      attributes: [
        text("langwatch.span.type", "evaluation"),
        text("langwatch.agent_judge.model", input.model),
        text("langwatch.agent_judge.outcome", input.outcome),
        count("langwatch.agent_judge.steps", steps.length),
      ],
    }),
    ...steps.map((step) =>
      spanOf({
        spanId: input.newSpanId(),
        parentSpanId: runSpanId,
        name:
          step.toolCalls.length > 0
            ? `Step ${step.number}: ${toolNamesOf({ step, offered }).join(", ")}`
            : `Step ${step.number}: answer`,
        startedAt: step.startedAt,
        endedAt: step.endedAt,
        attributes: [
          text("langwatch.span.type", "span"),
          count("langwatch.agent_judge.step", step.number),
          ...(step.toolCalls.length > 0
            ? [text("langwatch.agent_judge.calls", callsAttributeOf({ step, calls, offered }))]
            : []),
        ],
      }),
    ),
  ];
}
