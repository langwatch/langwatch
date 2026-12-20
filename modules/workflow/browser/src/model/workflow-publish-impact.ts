/** What publishing a workflow version changes: the online evaluations and guardrails it reaches. */

export type PublishImpactKind = "online_evaluation" | "guardrail";

export interface PublishImpactEntry {
  key: string;
  name: string;
  kind: PublishImpactKind;
}

export interface PublishImpactPinnedEntry extends PublishImpactEntry {
  /** The workflow version it stays on, or null when the version is not in the list. */
  staysOn: string | null;
}

export interface PublishImpact {
  changes: PublishImpactEntry[];
  unaffected: PublishImpactPinnedEntry[];
}

interface WorkflowEvaluator {
  id: string;
  workflowVersionId?: string | null;
}

interface ImpactMonitor {
  id: string;
  name: string;
  enabled: boolean;
  executionMode: string;
  evaluatorId: string | null;
  evaluatorLabel?: string | null;
}

interface EvaluatorVersionRow {
  workflowId: string | null;
  workflowVersionId?: string | null;
  labels: readonly string[];
}

interface ImpactGatewayGuardrail {
  id: string;
  name: string;
  evaluatorId: string;
  /** Set once archived; only whether it is set is read. */
  archivedAt: object | string | null;
}

/** Each pin is the workflow version a run uses; null follows the published one (ADR-267). */
type Pin = { runs: false } | { runs: true; workflowVersionId: string | null };

function monitorPin({
  monitor,
  evaluator,
  versions,
  workflowId,
}: {
  monitor: ImpactMonitor;
  evaluator: WorkflowEvaluator;
  versions: readonly EvaluatorVersionRow[] | undefined;
  workflowId: string;
}): Pin {
  const label = monitor.evaluatorLabel;
  const labelled = label ? versions?.find((version) => version.labels.includes(label)) : undefined;
  if (!labelled) return { runs: true, workflowVersionId: evaluator.workflowVersionId ?? null };
  if (labelled.workflowId !== workflowId) return { runs: false };
  return { runs: true, workflowVersionId: labelled.workflowVersionId ?? null };
}

type Placement = { entry: PublishImpactEntry; pin: Pin };

function monitorPlacements({
  monitors,
  evaluatorById,
  versionsByEvaluator,
  workflowId,
}: {
  monitors: readonly ImpactMonitor[];
  evaluatorById: ReadonlyMap<string, WorkflowEvaluator>;
  versionsByEvaluator: Readonly<Record<string, readonly EvaluatorVersionRow[] | undefined>>;
  workflowId: string;
}): Placement[] {
  return monitors.flatMap((monitor) => {
    const evaluator = monitor.evaluatorId ? evaluatorById.get(monitor.evaluatorId) : undefined;
    if (!monitor.enabled || !evaluator) return [];
    const kind: PublishImpactKind =
      monitor.executionMode === "AS_GUARDRAIL" ? "guardrail" : "online_evaluation";
    return [
      {
        entry: { key: `monitor:${monitor.id}`, name: monitor.name, kind },
        pin: monitorPin({
          monitor,
          evaluator,
          versions: versionsByEvaluator[evaluator.id],
          workflowId,
        }),
      },
    ];
  });
}

/** Gateway guardrails run the evaluator head, so its pin is theirs. */
function gatewayGuardrailPlacements({
  gatewayGuardrails,
  evaluatorById,
}: {
  gatewayGuardrails: readonly ImpactGatewayGuardrail[];
  evaluatorById: ReadonlyMap<string, WorkflowEvaluator>;
}): Placement[] {
  return gatewayGuardrails.flatMap((guardrail) => {
    const evaluator = evaluatorById.get(guardrail.evaluatorId);
    if (guardrail.archivedAt !== null || !evaluator) return [];
    return [
      {
        entry: {
          key: `gateway-guardrail:${guardrail.id}`,
          name: guardrail.name,
          kind: "guardrail",
        },
        pin: { runs: true, workflowVersionId: evaluator.workflowVersionId ?? null },
      },
    ];
  });
}

/**
 * Joins the evaluators a workflow backs with the enabled monitors and unarchived gateway
 * guardrails that run them. A monitor at a label runs the version carrying it; one at no label,
 * or a label no version carries, runs the evaluator head, as gateway guardrails always do.
 */
export function workflowPublishImpactOf({
  workflowId,
  evaluators,
  monitors,
  versionsByEvaluator,
  gatewayGuardrails,
  workflowVersions,
}: {
  workflowId: string;
  evaluators: readonly WorkflowEvaluator[];
  monitors: readonly ImpactMonitor[];
  versionsByEvaluator: Readonly<Record<string, readonly EvaluatorVersionRow[] | undefined>>;
  gatewayGuardrails: readonly ImpactGatewayGuardrail[];
  workflowVersions: readonly { id: string; version: string }[];
}): PublishImpact {
  const evaluatorById = new Map(evaluators.map((evaluator) => [evaluator.id, evaluator]));
  const placed = [
    ...monitorPlacements({ monitors, evaluatorById, versionsByEvaluator, workflowId }),
    ...gatewayGuardrailPlacements({ gatewayGuardrails, evaluatorById }),
  ];
  const impact: PublishImpact = { changes: [], unaffected: [] };
  for (const { entry, pin } of placed) {
    if (!pin.runs) continue;
    if (pin.workflowVersionId === null) {
      impact.changes.push(entry);
      continue;
    }
    const staysOn = workflowVersions.find((version) => version.id === pin.workflowVersionId);
    impact.unaffected.push({ ...entry, staysOn: staysOn?.version ?? null });
  }
  return impact;
}

/** The evaluators whose versions the join needs: those a monitor reaches at a label. */
export function labelledEvaluatorIdsOf({
  evaluators,
  monitors,
}: {
  evaluators: readonly WorkflowEvaluator[];
  monitors: readonly ImpactMonitor[];
}): string[] {
  const ids = new Set(evaluators.map((evaluator) => evaluator.id));
  const labelled = monitors.flatMap((monitor) =>
    monitor.enabled && monitor.evaluatorLabel && monitor.evaluatorId && ids.has(monitor.evaluatorId)
      ? [monitor.evaluatorId]
      : [],
  );
  return [...new Set(labelled)].toSorted();
}
