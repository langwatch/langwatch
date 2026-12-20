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

/** The evaluator a monitor runs: at its label when a version carries it, else the head. */
interface ResolvedEvaluator {
  type?: string;
  workflowId: string | null;
  workflowVersionId?: string | null;
  /** Set once archived; only whether it is set is read. */
  archivedAt?: object | string | null;
}

interface ImpactMonitor {
  id: string;
  name: string;
  enabled: boolean;
  executionMode: string;
  level?: string;
  evaluatorId: string | null;
  evaluator: ResolvedEvaluator | null;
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

function pinOf({
  evaluator,
  workflowId,
}: {
  evaluator: ResolvedEvaluator | null;
  workflowId: string;
}): Pin {
  if (!evaluator || evaluator.archivedAt) return { runs: false };
  if (evaluator.type !== undefined && evaluator.type !== "workflow") return { runs: false };
  if (evaluator.workflowId !== workflowId) return { runs: false };
  return { runs: true, workflowVersionId: evaluator.workflowVersionId ?? null };
}

type Placement = { entry: PublishImpactEntry; pin: Pin };

function monitorPlacements({
  monitors,
  workflowId,
}: {
  monitors: readonly ImpactMonitor[];
  workflowId: string;
}): Placement[] {
  return monitors.flatMap((monitor) => {
    if (!monitor.enabled) return [];
    const kind: PublishImpactKind =
      monitor.executionMode === "AS_GUARDRAIL" ? "guardrail" : "online_evaluation";
    return [
      {
        entry: { key: `monitor:${monitor.id}`, name: monitor.name, kind },
        pin: pinOf({ evaluator: monitor.evaluator, workflowId }),
      },
    ];
  });
}

/**
 * A gateway guardrail runs through an enabled guardrail monitor on its evaluator. With several,
 * on different labels, each is listed with the version it runs rather than guessing one.
 */
function gatewayGuardrailPlacements({
  gatewayGuardrails,
  monitors,
  workflowId,
}: {
  gatewayGuardrails: readonly ImpactGatewayGuardrail[];
  monitors: readonly ImpactMonitor[];
  workflowId: string;
}): Placement[] {
  return gatewayGuardrails.flatMap((guardrail) => {
    if (guardrail.archivedAt !== null) return [];
    const guardrailMonitors = monitors.filter(
      (candidate) =>
        candidate.enabled &&
        candidate.executionMode === "AS_GUARDRAIL" &&
        candidate.level !== "batch" &&
        candidate.evaluatorId === guardrail.evaluatorId,
    );
    const several = guardrailMonitors.length > 1;
    return guardrailMonitors.map((monitor) => ({
      entry: {
        key: `gateway-guardrail:${guardrail.id}:${monitor.id}`,
        name: several ? `${guardrail.name} (${monitor.name})` : guardrail.name,
        kind: "guardrail" as const,
      },
      pin: pinOf({ evaluator: monitor.evaluator, workflowId }),
    }));
  });
}

/**
 * Places the enabled monitors and unarchived gateway guardrails whose evaluator, at the version
 * they run, is on this workflow. Monitors arrive with that version resolved (label, else head),
 * and a gateway guardrail is listed once per enabled guardrail monitor, at the version it runs.
 */
export function workflowPublishImpactOf({
  workflowId,
  monitors,
  gatewayGuardrails,
  workflowVersions,
}: {
  workflowId: string;
  monitors: readonly ImpactMonitor[];
  gatewayGuardrails: readonly ImpactGatewayGuardrail[];
  workflowVersions: readonly { id: string; version: string }[];
}): PublishImpact {
  const placed = [
    ...monitorPlacements({ monitors, workflowId }),
    ...gatewayGuardrailPlacements({ gatewayGuardrails, monitors, workflowId }),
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
