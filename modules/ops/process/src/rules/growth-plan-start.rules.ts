import {
  isGrowthSeatEventPlan,
  type PlanSlotRow,
  SubscriptionStatus,
  type SubscriptionWrite,
  writtenPlanSlots,
} from "@langwatch/enterprise-billing-contract";

const isLiveGrowth = (row: PlanSlotRow): boolean =>
  row.status === SubscriptionStatus.ACTIVE && isGrowthSeatEventPlan(row.plan);

/**
 * The organizations the writes put on a live Growth seat plan. A row that already is one for the
 * organization starts nothing, so an edit of its limits is no start.
 */
export function findGrowthPlanStarts({
  stored,
  writes,
}: {
  stored: readonly PlanSlotRow[];
  writes: readonly SubscriptionWrite[];
}): string[] {
  const starts = writtenPlanSlots({ stored, writes }).filter(
    (written) =>
      isLiveGrowth(written) &&
      !stored.some(
        (row) =>
          row.id === written.id &&
          row.organizationId === written.organizationId &&
          isLiveGrowth(row),
      ),
  );
  return [...new Set(starts.map(({ organizationId }) => organizationId))];
}
