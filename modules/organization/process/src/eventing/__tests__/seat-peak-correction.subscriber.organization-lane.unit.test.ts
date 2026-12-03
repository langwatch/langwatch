/**
 * @vitest-environment node
 * @unit
 * @see modules/organization/specs/seat-peak.feature
 */
import {
  AUTHZ_GRANTS_EVENT_VERSION_LATEST,
  ROLE_DELETED_EVENT_TYPE,
} from "@langwatch/authz-contract";
import { createTenantId, type Event, type EventSubscriberDefinition } from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { SeatPeakCorrectionService } from "../../services/seat-peak-correction.service.ts";
import { buildSeatPeakPipeline } from "../seat-peak.pipeline.ts";

const ORGANIZATION_WIDE_LANES = [
  "organization_seat_peak.seatPeakGrantRoleChanged",
  "organization_seat_peak.seatPeakGrantRevoked",
  "organization_seat_peak.seatPeakRolePermissionsChanged",
  "organization_seat_peak.seatPeakRoleDeleted",
];
/** How long one organization-wide correction ran under load in production. */
const SLOW_CORRECTION_MS = 70_000;

function lanes(): Map<string, EventSubscriberDefinition> {
  const pipeline = buildSeatPeakPipeline({
    fold: async () => undefined,
    opener: { open: async () => undefined },
    sender: () => ({ send: async () => undefined }),
    retention: { deleteDispatchedBefore: async () => 0 },
    corrections: SeatPeakCorrectionService.create({
      seats: createApiFixture(),
      peaks: createApiFixture(),
      organizationIdsForMember: async () => [],
      changes: () => createApiFixture(),
    }),
  });
  const mounted = new Map<string, EventSubscriberDefinition>();
  const registry = createApiFixture<
    Parameters<NonNullable<typeof pipeline.globalProjections>[number]["register"]>[0]
  >({
    registerEventSubscriber: (subscriber) => void mounted.set(subscriber.name, subscriber),
  });
  for (const projection of pipeline.globalProjections ?? []) projection.register(registry);
  return mounted;
}

/** An authz event about one API key role of one organization. */
function keyRoleEvent({
  organizationId,
  roleId,
}: {
  organizationId: string;
  roleId: string;
}): Event {
  return {
    id: `evt-${roleId}`,
    aggregateId: roleId,
    aggregateType: "authz_role",
    tenantId: createTenantId(organizationId),
    createdAt: 0,
    occurredAt: 0,
    type: ROLE_DELETED_EVENT_TYPE,
    version: AUTHZ_GRANTS_EVENT_VERSION_LATEST,
    data: { roleId, actor: { type: "system", id: null } },
  };
}

describe("organization's organization-wide seat corrections", () => {
  describe.each(ORGANIZATION_WIDE_LANES)("given the %s lane", (name) => {
    const lane = lanes().get(name);
    const options = lane?.options;
    const acmeRoleA = keyRoleEvent({ organizationId: "acme", roleId: "apikey-role-a" });
    const acmeRoleB = keyRoleEvent({ organizationId: "acme", roleId: "apikey-role-b" });
    const other = keyRoleEvent({ organizationId: "other", roleId: "apikey-role-c" });

    /** @scenario "A burst of key role deletions corrects an organization's seats one read at a time" */
    it("runs one organization's corrections in one lane, whichever role each names", () => {
      const groupKey = options?.groupKeyFn;

      expect(groupKey?.(acmeRoleA)).toBeDefined();
      expect(groupKey?.(acmeRoleA)).toBe(groupKey?.(acmeRoleB));
      expect(groupKey?.(acmeRoleA)).not.toBe(groupKey?.(other));
    });

    /** @scenario "A burst of key role deletions corrects an organization's seats one read at a time" */
    it("folds a burst into one waiting correction for longer than a slow correction runs", () => {
      const strategy = options?.deduplication;
      const deduplication = strategy === "aggregate" ? undefined : strategy;

      expect(deduplication?.makeId(acmeRoleA)).toBe(deduplication?.makeId(acmeRoleB));
      expect(deduplication?.makeId(acmeRoleA)).not.toBe(deduplication?.makeId(other));
      expect(deduplication?.ttlMs).toBeGreaterThan(SLOW_CORRECTION_MS);
      expect(deduplication?.extend).toBe(true);
    });
  });
});
