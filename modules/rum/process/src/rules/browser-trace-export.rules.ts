/**
 * An OTLP/JSON trace export from a public browser, rebuilt from the fields the door knows
 * (ADR-058). A container the door walks must have its shape; a leaf field without its shape is
 * left behind, and so is every field named nowhere below.
 */
import { RUM_SERVICE_NAME } from "@langwatch/react-rum/constants";
import { z } from "zod";

const text = z.string().optional().catch(undefined);
const number = z.number().optional().catch(undefined);
/** A 64-bit integer, which OTLP/JSON writes as either. */
const integer = z.union([z.string(), z.number()]).optional().catch(undefined);

const scalarValue = z.object({
  stringValue: text,
  boolValue: z.boolean().optional().catch(undefined),
  intValue: integer,
  doubleValue: number,
  bytesValue: text,
});
/** An attribute holds a scalar, or a list or map of scalars; anything deeper is left behind. */
const attributeValue = z.object({
  ...scalarValue.shape,
  arrayValue: z
    .object({ values: z.array(scalarValue) })
    .optional()
    .catch(undefined),
  kvlistValue: z
    .object({ values: z.array(z.object({ key: z.string(), value: scalarValue.optional() })) })
    .optional()
    .catch(undefined),
});

const attribute = z.object({ key: text, value: attributeValue.optional().catch(undefined) });
const attributes = z.array(attribute).optional();

const scopeSchema = z.object({
  name: text,
  version: text,
  attributes,
  droppedAttributesCount: number,
});

const eventSchema = z.object({
  timeUnixNano: integer,
  name: text,
  attributes,
  droppedAttributesCount: number,
});

const linkSchema = z.object({
  traceId: text,
  spanId: text,
  traceState: text,
  attributes,
  droppedAttributesCount: number,
  flags: number,
});

const spanSchema = z.object({
  traceId: text,
  spanId: text,
  traceState: text,
  parentSpanId: text,
  flags: number,
  name: text,
  kind: integer,
  startTimeUnixNano: integer,
  endTimeUnixNano: integer,
  attributes,
  droppedAttributesCount: number,
  events: z.array(eventSchema).optional(),
  droppedEventsCount: number,
  links: z.array(linkSchema).optional(),
  droppedLinksCount: number,
  status: z.object({ message: text, code: integer }).optional(),
});

const resourceSpansSchema = z.object({
  resource: z.object({ attributes, droppedAttributesCount: number }).optional(),
  scopeSpans: z
    .array(
      z.object({
        scope: scopeSchema.optional(),
        spans: z.array(spanSchema).optional(),
        schemaUrl: text,
      }),
    )
    .optional(),
  schemaUrl: text,
});

const traceExportSchema = z.object({
  resourceSpans: z.array(resourceSpansSchema).min(1),
});

type OtlpResourceSpans = z.infer<typeof resourceSpansSchema>;
export type BrowserTraceExport = z.infer<typeof traceExportSchema>;

type ParsedTraceExport =
  | Readonly<{ walkable: true; traceExport: BrowserTraceExport }>
  | Readonly<{ walkable: false }>;

/** The export rebuilt from the fields the door knows, or the body refused as malformed. */
export function parseTraceExport(body: string): ParsedTraceExport {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { walkable: false };
  }
  const parsed = traceExportSchema.safeParse(json);
  return parsed.success ? { walkable: true, traceExport: parsed.data } : { walkable: false };
}

/** Total spans across every resource and scope in the export. */
export function countSpans(resourceSpans: readonly OtlpResourceSpans[]): number {
  let count = 0;
  for (const resourceSpan of resourceSpans) {
    for (const scopeSpan of resourceSpan.scopeSpans ?? []) {
      count += scopeSpan.spans?.length ?? 0;
    }
  }
  return count;
}

const OWNED_ATTRIBUTES: ReadonlySet<string> = new Set(["service.name", "langwatch.origin"]);

/** Identity is overwritten, not validated: a repeated `service.name` beats a first-match check. */
export function withPlatformIdentity(traceExport: BrowserTraceExport): BrowserTraceExport {
  return {
    ...traceExport,
    resourceSpans: traceExport.resourceSpans.map((resourceSpan) => {
      const resource = resourceSpan.resource ?? {};
      return {
        ...resourceSpan,
        resource: {
          ...resource,
          attributes: [
            ...(resource.attributes ?? []).filter(
              ({ key }) => key === undefined || !OWNED_ATTRIBUTES.has(key),
            ),
            { key: "service.name", value: { stringValue: RUM_SERVICE_NAME } },
            { key: "langwatch.origin", value: { stringValue: "platform_internal" } },
          ],
        },
      };
    }),
  };
}
