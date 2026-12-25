/** @vitest-environment jsdom */
/**
 * Pausing one tenant from the groups card while the queue is idle.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const pause = vi.fn();
  const mutation = (mutate = vi.fn()) => ({
    useMutation: () => ({ mutate, reset: vi.fn(), isPending: false }),
  });
  return {
    pause,
    ops: {
      listGroups: {
        useQuery: () => ({ data: { groups: [], total: 0 }, isLoading: false, dataUpdatedAt: 1 }),
      },
      listPausedTenants: { useQuery: () => ({ data: [] }) },
      getGrafanaLinkConfig: { useQuery: () => ({ data: null }) },
      drainGroup: mutation(),
      drainTenant: mutation(),
      unblockGroup: mutation(),
      moveToDlq: mutation(),
      pauseTenant: mutation(pause),
      unpauseTenant: mutation(),
    },
  };
});
vi.mock("../../../behavior/ops-api.ts", () => ({
  api: { useUtils: () => ({}), ops: mocks.ops },
}));
vi.mock("../../../behavior/ops-session.ts", () => ({
  useOpsPermission: () => ({ hasAccess: true }),
}));
vi.mock("../../../behavior/ops-feedback.ts", () => ({
  useOpsToaster: () => ({ create: vi.fn() }),
  useShowErrorToast: () => vi.fn(),
}));
vi.mock("../../../behavior/ops-overlays.ts", () => ({
  useOpsOverlay: () => ({ value: null, open: vi.fn(), close: vi.fn() }),
  readOverlayParts: () => null,
}));
vi.mock("../ui/blocks/reap-stranded-groups-action.tsx", () => ({
  ReapStrandedGroupsAction: () => null,
}));

import { GroupsCard } from "../ui/sections/groups-card.tsx";

afterEach(cleanup);

describe("given a queue with no group waiting", () => {
  describe("when the operator types an organization's id", () => {
    /** @scenario "The Ops console can pause every tenant the copy names" */
    it("offers to pause it and pauses that tenant", async () => {
      renderWithDesignSystem(<GroupsCard queueNames={["jobs"]} />);

      fireEvent.change(await screen.findByLabelText("Search groups, or an id to pause"), {
        target: { value: "organization_abc" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Pause tenant" }));

      expect(mocks.pause).toHaveBeenCalledExactlyOnceWith({
        queueName: "jobs",
        tenantId: "organization_abc",
      });
    });
  });
});
