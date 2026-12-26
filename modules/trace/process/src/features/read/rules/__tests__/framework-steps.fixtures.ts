/**
 * Steps as supported frameworks sent them, read through ingest and as each viewer sees them. The
 * data is synthetic. Not covered: OpenAI's log records, which hold a conversation and no step.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { OtlpAnyValue, OtlpKeyValue } from "@langwatch/otlp/trace-request";
import type { CategoryVisibility, Protections, Span } from "@langwatch/trace-contract";
import { z } from "zod";

import { traceReadMapperPorts } from "../../../../rules/trace-read-mapper-ports.rules.ts";
import { mapSpansToDetailDtos } from "../../../../rules/trace-read-mappers.rules.ts";
import { TraceCanonicalisationService } from "../../../derivation/services/trace-canonicalisation.service.ts";
import { mapNormalizedSpanToSpan } from "../../../legacy/rules/trace-legacy-span-mapping.rules.ts";
import { SpanNormalizationPipelineService } from "../../../span/services/span-normalization.service.ts";
import { applySpanProtections, spanEventContentGate } from "../trace-read-redaction.rules.ts";
import steps from "./fixtures/framework-steps.json";

const attributesSchema = z.record(z.string(), z.unknown());

const sentSpanSchema = z.object({
  name: z.string(),
  scope: z.object({ name: z.string() }),
  attributes: attributesSchema,
  events: z.array(z.object({ name: z.string(), attributes: attributesSchema })),
});

const frameworkStepSchema = z.object({
  id: z.string(),
  framework: z.string(),
  version: z.string(),
  span: sentSpanSchema,
  /** What was asked and answered in the step's input or output. */
  talk: z.array(z.string()),
  /** What a tool was given, returned or is described by. */
  tool: z.array(z.string()),
  /** Why the talk of a side stays hidden, on the sides where it does. */
  staysHidden: z.object({ input: z.string(), output: z.string() }).partial().optional(),
});

type SentSpan = z.infer<typeof sentSpanSchema>;
export type FrameworkStep = z.infer<typeof frameworkStepSchema>;

/** Every step of the fixture. A row added to the file is read with no change here. */
export const FRAMEWORK_STEPS: readonly FrameworkStep[] = z.array(frameworkStepSchema).parse(steps);

function toOtlpValue(value: unknown): OtlpAnyValue {
  if (value == null) return {};
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number") {
    return Number.isInteger(value) ? { intValue: value } : { doubleValue: value };
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toOtlpValue) } };

  return { kvlistValue: { values: toOtlpAttributes(attributesSchema.parse(value)) } };
}

const toOtlpAttributes = (attributes: Record<string, unknown>): OtlpKeyValue[] =>
  Object.entries(attributes)
    .filter(([, value]) => value != null)
    .map(([key, value]) => ({ key, value: toOtlpValue(value) }));

const ingest = SpanNormalizationPipelineService.create(TraceCanonicalisationService.create());
const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };

/** A viewer inside or outside the audience of a project's tool calls. */
export function viewerOfTools({ canSee }: { canSee: boolean }): Protections {
  return {
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    contentCategories: {
      input: visible,
      output: visible,
      system: visible,
      tools: { canSee, restrictVisibleTo: "Admins" },
    },
  };
}

/** What a read shows of a step, over REST or in the drawer. */
interface StepRead {
  input?: unknown;
  output?: unknown;
  params?: unknown;
  events?: unknown;
}

/** A sent step as ingest maps it, and as one viewer reads it. */
export function readStep({ sent, protections }: { sent: SentSpan; protections: Protections }): {
  captured: Span;
  rest: StepRead;
  drawer: StepRead;
} {
  const stored = ingest.normalizeSpanReceived({
    tenantId: "project-1",
    span: {
      traceId: "0af7651916cd43dd8448eb211c80319c",
      spanId: "b7ad6b7169203331",
      parentSpanId: null,
      name: sent.name,
      kind: 1,
      startTimeUnixNano: "1700000000000000000",
      endTimeUnixNano: "1700000001000000000",
      attributes: toOtlpAttributes(sent.attributes),
      events: sent.events.map(({ name, attributes }) => ({
        name,
        timeUnixNano: "1700000000500000000",
        attributes: toOtlpAttributes(attributes),
      })),
      links: [],
      status: { code: null, message: null },
      flags: null,
      droppedAttributesCount: 0,
      droppedEventsCount: 0,
      droppedLinksCount: 0,
    },
    resource: null,
    instrumentationScope: { name: sent.scope.name, version: null },
  });
  const captured = mapNormalizedSpanToSpan(stored);
  const { input, output, params } = applySpanProtections({
    span: captured,
    protections,
    redactions: new Set(),
  });
  const [detail] = mapSpansToDetailDtos({
    spans: [captured],
    protections,
    ports: traceReadMapperPorts,
  });
  if (!detail) throw new Error(`No drawer read of ${sent.name}`);

  return {
    captured,
    rest: {
      input,
      output,
      params,
      events: stored.events.map(spanEventContentGate({ protections })),
    },
    drawer: detail,
  };
}

/** Which of the texts a value holds, as an object or as JSON inside a string. */
export function textsIn({ value, texts }: { value: unknown; texts: readonly string[] }): string[] {
  const printed = JSON.stringify(value ?? null).replaceAll("\\", "");

  return texts.filter((text) => printed.includes(text));
}
