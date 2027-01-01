/**
 * What a guardrail's evaluator reads of the call in flight, from the variables the guardrail maps.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import { passesEvaluatorDataThrough } from "@langwatch/evaluation-contract";
import type {
  GatewayGuardrailDirection,
  GatewayGuardrailVariables,
  GuardrailDirection,
  GuardrailWireDirection,
} from "@langwatch/gateway-contract";

type CallText = Readonly<{ input: string; output: string }>;
/** What an evaluator is given: the parts of the call, and each other variable by its name. */
export type GuardrailEvaluatorData = CallText & Readonly<Record<string, string>>;

/** The parts of a call the data plane sends with a check. */
export type GuardrailCheckContent = {
  messages?: unknown;
  output?: unknown;
  chunk?: unknown;
  tools?: unknown;
  mcps?: unknown;
};

/** The direction a guardrail is stored under, for the one a check arrives with. */
export const GUARDRAIL_STORED_DIRECTION: Record<GuardrailWireDirection, GatewayGuardrailDirection> =
  { request: "PRE", response: "POST", stream_chunk: "STREAM_CHUNK" };

/** The direction a guardrail is stored under, for the one a key attaches it at. */
export const GUARDRAIL_ATTACHED_DIRECTION: Record<GuardrailDirection, GatewayGuardrailDirection> = {
  pre: "PRE",
  post: "POST",
  stream_chunk: "STREAM_CHUNK",
};

/** Every direction a check runs: a streamed answer checked whole also has its chunk guardrails. */
export const GUARDRAIL_CHECKED_DIRECTIONS: Record<
  GuardrailWireDirection,
  readonly GatewayGuardrailDirection[]
> = { request: ["PRE"], response: ["POST", "STREAM_CHUNK"], stream_chunk: ["STREAM_CHUNK"] };

/** Whether the gateway sends the request with a check after the model call. */
export function guardrailReadsRequest({
  direction,
  usesMonitor,
  variables,
}: {
  direction: GatewayGuardrailDirection;
  usesMonitor: boolean;
  variables: GatewayGuardrailVariables | null;
}): boolean {
  if (usesMonitor || direction !== "POST") return false;
  return Object.values(variables ?? {}).includes("input");
}

/**
 * A program reads its variables by the names it declares, so they travel as mappings beside only
 * the parts of the call they read. A built-in evaluator has input, output and the names in a
 * judge's prompt, so each is filled here. A part no variable maps stays empty.
 */
export function guardrailEvaluatorDataOf({
  checkType,
  variables,
  call,
}: {
  checkType: string;
  variables: GatewayGuardrailVariables | null;
  call: CallText;
}): {
  data: GuardrailEvaluatorData;
  mappings: { mapping: Record<string, { source: string }> } | null;
} {
  const mapped = variables ?? {};
  if (passesEvaluatorDataThrough(checkType)) {
    const read = new Set(Object.values(mapped));
    return {
      data: {
        input: read.has("input") ? call.input : "",
        output: read.has("output") ? call.output : "",
      },
      mappings: {
        mapping: Object.fromEntries(
          Object.entries(mapped).map(([name, source]) => [name, { source }]),
        ),
      },
    };
  }
  return {
    data: {
      input: "",
      output: "",
      ...Object.fromEntries(Object.entries(mapped).map(([name, source]) => [name, call[source]])),
    },
    mappings: null,
  };
}

function asText(value: unknown): string {
  if (value === undefined || value === null) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * Turn the content the data plane sent into the input/output pair evaluators
 * expect. Request-direction content carries the prompt, response and
 * stream_chunk carry generated text.
 */
export function guardrailCallTextOf({
  direction,
  content,
  toolsFirst = false,
  readsRequest = false,
}: {
  direction: GuardrailWireDirection;
  content: GuardrailCheckContent | undefined;
  /** Tools and MCP servers before the messages, which grow at the end turn by turn. */
  toolsFirst?: boolean;
  /** Whether a check after the model call reads the request that came with the reply. */
  readsRequest?: boolean;
}): CallText {
  if (direction === "request" || readsRequest) {
    // tools and mcps are part of what a request-direction guardrail is meant
    // to inspect. Scoring only the messages would let a policy that exists to
    // catch a dangerous tool call pass on an empty string.
    const parts = (
      toolsFirst
        ? [content?.tools, content?.mcps, content?.messages]
        : [content?.messages, content?.tools, content?.mcps]
    )
      .filter((part) => part !== undefined && part !== null)
      .map(asText)
      .filter((part) => part !== "");

    const output = direction === "response" ? asText(content?.output) : "";
    return { input: parts.join("\n"), output };
  }

  if (direction === "response") {
    return { input: "", output: asText(content?.output) };
  }

  return { input: "", output: asText(content?.chunk) };
}
