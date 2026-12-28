import { NON_BILLABLE_ATTR } from "@langwatch/span-normalisation";
import type {
  Protections,
  Evaluation,
  SpanTreeNode,
  SpanResourceInfo,
  TraceHeader,
  TraceResourceInfoDto,
} from "@langwatch/trace-contract";

import { protectByOwner } from "../features/braid/rules/braided-span-owner.rules.ts";
import { gateLegacyEvaluationContent } from "./evaluation-content-gate.rules.ts";
import { protectAttributes, withoutRestrictedCopies } from "./trace-read-mappers.rules.ts";

/**
 * Gates for v2 trace read DTOs: enforces same Protections on both transports
 * (authenticated and anonymous share). Cost gated by cost:view permission.
 */

/** Strip provider spend from a header for a viewer without cost:view. */
export function gateHeaderCost({
  header,
  protections,
}: {
  header: TraceHeader;
  protections: Protections;
}): TraceHeader {
  if (protections.canSeeCosts === true) return header;
  return { ...header, totalCost: null, nonBilledCost: 0 };
}

/** Waterfall nodes without spend for a viewer without cost:view, or a restricted model or type. */
export function gateTreeNodes({
  nodes,
  protections,
}: {
  nodes: SpanTreeNode[];
  protections: Protections;
}): SpanTreeNode[] {
  const visible = protections.hiddenAttributes?.length
    ? nodes.map((row) => withoutRestrictedCopies({ row, protections }))
    : nodes;
  if (protections.canSeeCosts === true) return visible;
  return visible.map((node) => (node.cost == null ? node : { ...node, cost: null }));
}

/** Each span gated by its owner's protections, the reader's by theirs (ADR-201 §5). */
export function gateTreeNodesByOwner({
  nodes,
  reader,
  owners,
}: {
  nodes: SpanTreeNode[];
  reader: Protections;
  owners: ReadonlyMap<string, Protections>;
}): SpanTreeNode[] {
  return protectByOwner({
    items: nodes,
    reader,
    owners,
    protect: (group, protections) => gateTreeNodes({ nodes: group, protections }),
  });
}

/**
 * Strip session spend for viewers without cost:view. Zeroed rather than nulled
 * to match existing chip rendering.
 */
export function gateSessionCost<T extends { totalCost: number }>({
  sessions,
  protections,
}: {
  sessions: T[];
  protections: Protections;
}): T[] {
  if (protections.canSeeCosts === true) return sessions;
  return sessions.map((session) => ({ ...session, totalCost: 0 }));
}

/**
 * The resource pane: the trace's resources from the reader's root span (a braided span is never
 * the root), and every span's, each gated by its owner's protections (ADR-201 §5).
 */
export function resourceInfoOf({
  rows,
  protections,
  ownerProtections,
}: {
  rows: SpanResourceInfo[];
  protections: Protections;
  ownerProtections: ReadonlyMap<string, Protections>;
}): TraceResourceInfoDto {
  const ownRows = rows.filter((row) => row.ownerProjectId === undefined);
  const root = ownRows.find((row) => row.parentSpanId == null) ?? ownRows[0] ?? null;
  return gateResources({
    resources: {
      rootSpanId: root?.spanId ?? null,
      resourceAttributes: withoutHiddenResourceAttrs(root?.resourceAttributes ?? {}),
      scope: root ? { name: root.scopeName ?? "", version: root.scopeVersion } : null,
      spans: rows.map((row) => ({
        spanId: row.spanId,
        parentSpanId: row.parentSpanId,
        resourceAttributes:
          row.ownerProjectId === undefined
            ? withoutHiddenResourceAttrs(row.resourceAttributes)
            : withoutIngestKey(row.resourceAttributes),
        scope: { name: row.scopeName ?? "", version: row.scopeVersion },
        ...(row.ownerProjectId === undefined ? {} : { ownerProjectId: row.ownerProjectId }),
      })),
    },
    protections,
    ownerProtections,
  });
}

const OWNING_PROJECT_AUDIENCE = "members of the owning project";
const HIDDEN_FROM_READER = { canSee: false, restrictVisibleTo: OWNING_PROJECT_AUDIENCE };

/**
 * What an owner whose protections were not resolved lets a reader see: nothing. Every category is
 * named, as a missing system or tools category reads as visible.
 */
const UNRESOLVED_OWNER: Protections = {
  canSeeCosts: false,
  canSeeCapturedInput: false,
  canSeeCapturedOutput: false,
  capturedInputVisibleTo: OWNING_PROJECT_AUDIENCE,
  capturedOutputVisibleTo: OWNING_PROJECT_AUDIENCE,
  contentCategories: {
    input: HIDDEN_FROM_READER,
    output: HIDDEN_FROM_READER,
    system: HIDDEN_FROM_READER,
    tools: HIDDEN_FROM_READER,
  },
  hiddenAttributes: [{ pattern: "*", visibleTo: OWNING_PROJECT_AUDIENCE }],
};

/**
 * Resource attributes under the viewer's own rules, the same as a trace's attributes; a braided
 * span's under its owner's (ADR-201 §5), all hidden where those were not resolved.
 */
export function gateResources({
  resources,
  protections,
  ownerProtections = new Map(),
}: {
  resources: TraceResourceInfoDto;
  protections: Protections;
  ownerProtections?: ReadonlyMap<string, Protections>;
}): TraceResourceInfoDto {
  const protectionsOf = (ownerProjectId: string | null | undefined): Protections => {
    if (!ownerProjectId) return protections;
    const owner = ownerProtections.get(ownerProjectId);

    return owner?.hiddenAttributes ? owner : UNRESOLVED_OWNER;
  };

  return {
    ...resources,
    resourceAttributes: protectAttributes({
      attributes: resources.resourceAttributes,
      protections,
    }),
    spans: resources.spans.map((span) => ({
      ...span,
      resourceAttributes: protectAttributes({
        attributes: span.resourceAttributes,
        protections: protectionsOf(span.ownerProjectId),
      }),
    })),
  };
}

/**
 * Evaluator verdicts follow content visibility: inputs and stacktraces never shared, details
 * and error text only for viewers who may read input, output AND tool calls.
 */
export function gateEvaluations({
  evaluations,
  protections,
}: {
  evaluations: Evaluation[];
  protections: Protections;
}): Evaluation[] {
  return evaluations.map((evaluation) => {
    const gated = gateLegacyEvaluationContent({ evaluation, protections });
    return {
      ...gated,
      inputs: undefined,
      error: gated.error ? { ...gated.error, stacktrace: [] } : gated.error,
    };
  });
}

/**
 * Internal cost-classification markers filtered from drawer resource view.
 * Fixed set, independent of viewer. Applied before gateResources.
 */
const HIDDEN_RESOURCE_ATTRS: ReadonlySet<string> = new Set([NON_BILLABLE_ATTR]);

/** Stamped by the ingestion receiver: the key a span was sent with, the sending project's own. */
export const API_KEY_ID_ATTRIBUTE = "langwatch.api_key.id";

/** Resources shown outside the project that sent them: a share page, or a braided span. */
export function withoutIngestKey(attrs: Record<string, string>): Record<string, string> {
  const { [API_KEY_ID_ATTRIBUTE]: _apiKeyId, ...rest } = withoutHiddenResourceAttrs(attrs);
  return rest;
}

export function withoutHiddenResourceAttrs(attrs: Record<string, string>): Record<string, string> {
  let hasHidden = false;
  for (const key of HIDDEN_RESOURCE_ATTRS) {
    if (key in attrs) {
      hasHidden = true;
      break;
    }
  }
  if (!hasHidden) return attrs;
  return Object.fromEntries(
    Object.entries(attrs).filter(([key]) => !HIDDEN_RESOURCE_ATTRS.has(key)),
  );
}
