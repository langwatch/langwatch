/**
 * The screening's own trace on the AI gateway and the outcome span that joins it, in ids and
 * enums only (ADR-223, the gateway revision). Spec: specs/auth/sign-up-screening.feature
 */
import { createHash } from "node:crypto";

import type { InstantEvalGatewayTrace } from "@langwatch/instant-eval-judge-contract";
import type {
  SignUpDoor,
  SignUpModelNoAnswerReason,
  SignUpScreenedEventData,
} from "@langwatch/organization-contract";
import { DEFAULT_PII_REDACTION_LEVEL, type RecordSpanCommandData } from "@langwatch/trace-contract";

/** A screening's trace and the span the gateway's span nests under. */
export type SignUpScreeningTrace = Readonly<{ traceId: string; spanId: string }>;

/**
 * Per no-answer: whether the call was sent, so the check is a trace (the gateway may refuse it
 * before its own span), and whether the outcome span reads as an error.
 */
const NO_ANSWER_OUTCOMES: Readonly<
  Record<SignUpModelNoAnswerReason, Readonly<{ sent: boolean; isError: boolean }>>
> = {
  model_timed_out: { sent: true, isError: true },
  model_failed: { sent: true, isError: true },
  model_capped: { sent: true, isError: false },
  model_unavailable: { sent: false, isError: false },
  prompt_unavailable: { sent: false, isError: false },
};

/** OTLP's span status codes. */
const STATUS_OK = 1;
const STATUS_ERROR = 2;

/** Derived from the screening id, so the worker's outcome span finds the trace the call joined. */
export function signUpScreeningTraceOf({
  screeningId,
}: {
  screeningId: string;
}): SignUpScreeningTrace {
  const digest = createHash("sha256").update(`sign-up-screening:${screeningId}`).digest("hex");
  return { traceId: digest.slice(0, 32), spanId: digest.slice(32, 48) };
}

/** What the gateway is told: the trace to join, the door and the prompt version, never text. */
export function signUpScreeningGatewayTraceOf({
  screeningId,
  door,
  prompt,
}: {
  screeningId: string;
  door: SignUpDoor;
  prompt: Readonly<{ handle: string; version: number }>;
}): InstantEvalGatewayTrace {
  const { traceId, spanId } = signUpScreeningTraceOf({ screeningId });
  return {
    traceparent: `00-${traceId}-${spanId}-01`,
    metadata: {
      screening_door: door,
      screening_prompt_handle: prompt.handle,
      screening_prompt_version: String(prompt.version),
    },
  };
}

/** Whether the screening asked the gateway at all, so its trace exists to join. */
export function wasSentToGateway(fact: SignUpScreenedEventData): boolean {
  if (fact.modelAnswer !== undefined) return true;
  if (fact.modelReason === undefined || fact.promptVersion === undefined) return false;
  return NO_ANSWER_OUTCOMES[fact.modelReason].sent;
}

/** The outcome as the parent span of the gateway's: the fact's ids and enums, nothing else. */
export function signUpScreeningOutcomeSpanOf({
  fact,
  projectId,
  recordedAt,
}: {
  fact: SignUpScreenedEventData;
  projectId: string;
  recordedAt: number;
}): RecordSpanCommandData {
  const { traceId, spanId } = signUpScreeningTraceOf({ screeningId: fact.screeningId });
  const metadata: [string, string | number | undefined][] = [
    ["screening_door", fact.door],
    ["screening_verdict", fact.decision],
    ["screening_decided_by", fact.decidedBy],
    ["screening_model_answer", fact.modelAnswer],
    ["screening_refuse_probability", fact.modelRefuseProbability],
    ["screening_no_answer_reason", fact.modelReason],
    ["screening_prompt_handle", fact.promptHandle],
    ["screening_prompt_version", fact.promptVersion?.toString()],
  ];
  return {
    tenantId: projectId,
    span: {
      traceId,
      spanId,
      traceState: null,
      parentSpanId: null,
      name: "sign-up screening",
      kind: 1,
      startTimeUnixNano: nanosOf(fact.occurredAt),
      endTimeUnixNano: nanosOf(Math.max(recordedAt, fact.occurredAt)),
      attributes: [
        { key: "langwatch.span.type", value: { stringValue: "workflow" } },
        ...metadata.flatMap(([key, value]) =>
          value === undefined
            ? []
            : [
                {
                  key: `langwatch.metadata.${key}`,
                  value:
                    typeof value === "number" ? { doubleValue: value } : { stringValue: value },
                },
              ],
        ),
      ],
      events: [],
      links: [],
      status: {
        code:
          fact.modelReason && NO_ANSWER_OUTCOMES[fact.modelReason].isError
            ? STATUS_ERROR
            : STATUS_OK,
        message: fact.modelReason ?? null,
      },
      droppedAttributesCount: 0,
      droppedEventsCount: 0,
      droppedLinksCount: 0,
    },
    resource: {
      attributes: [{ key: "service.name", value: { stringValue: "langwatch-sign-up-screening" } }],
    },
    instrumentationScope: { name: "langwatch.organization.sign-up-screening", version: null },
    piiRedactionLevel: DEFAULT_PII_REDACTION_LEVEL,
    occurredAt: recordedAt,
  };
}

/** Milliseconds as OTLP's nanosecond string, exact past the float's safe integers. */
function nanosOf(ms: number): string {
  return (BigInt(Math.trunc(ms)) * 1_000_000n).toString();
}
