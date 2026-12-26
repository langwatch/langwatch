/**
 * @vitest-environment node
 * The Models Usage read, stated once and run against the memory twin. The ClickHouse tier is
 * covered by gateway-langwatch-models-spend.integration.test.ts with the same seed.
 * Spec: modules/gateway/specs/langwatch-models-usage.feature
 */
import { INSTANT_EVAL_REQUEST_TYPE } from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import { foldLangWatchModelsSpend } from "../../rules/gateway-langwatch-models-spend.rules.ts";
import { MemoryGatewayLangWatchModelsSpendRepository } from "../memory/memory.gateway-langwatch-models-spend.repository.ts";
import { MemoryGatewaySpendEventsRepository } from "../memory/memory.gateway-spend-events.repository.ts";
import {
  DAY_MS,
  EXPECTED_SEEDED_GROUPS,
  FIRST_DAY_MS,
  seedModelsSpend,
} from "./support/langwatch-models-spend.seed.ts";

const ids = { projectA: "project-a", projectB: "project-b", foreignProject: "project-foreign" };
const window = { fromMs: FIRST_DAY_MS, toMs: FIRST_DAY_MS + 4 * DAY_MS };

async function seeded() {
  const spendEvents = MemoryGatewaySpendEventsRepository.create();
  await seedModelsSpend({
    spendEvents,
    ids,
    organizationId: "org-1",
    foreignOrganizationId: "org-2",
  });
  return {
    spendEvents,
    repository: MemoryGatewayLangWatchModelsSpendRepository.create(spendEvents),
  };
}

const ofGroups = (
  groups: Awaited<ReturnType<MemoryGatewayLangWatchModelsSpendRepository["findGroups"]>>,
) =>
  groups
    .toSorted((a, b) => `${a.day}${a.model}`.localeCompare(`${b.day}${b.model}`))
    .map((g) => [
      g.day,
      g.model,
      g.requestType,
      g.projectId,
      g.calls,
      g.inputTokens,
      g.characters,
      g.costNanoUsd,
    ]);

describe("given the memory Models Usage twin", () => {
  describe("when the organization's projects are read", () => {
    /** @scenario A call is a request, not a row */
    it("counts a 50-request run as 50 calls and a plain row as one, each request once", async () => {
      const { repository } = await seeded();

      const groups = await repository.findGroups({
        tenantIds: [ids.projectA, ids.projectB],
        ...window,
      });

      expect(ofGroups(groups)).toEqual(EXPECTED_SEEDED_GROUPS(ids).map((row) => [...row]));
      expect(groups.reduce((sum, g) => sum + g.calls, 0)).toBe(55);
    });

    /** @scenario "A call paid from credits is counted" */
    it("counts a LangWatch models call paid from credits, as an API key call writes it", async () => {
      const { repository } = await seeded();

      const groups = await repository.findGroups({ tenantIds: [ids.projectA], ...window });

      expect(groups.filter((g) => g.requestType === "langwatch_models")).toEqual([
        expect.objectContaining({
          model: "langwatch/judge-preview",
          calls: 1,
          costNanoUsd: 22_100n,
        }),
      ]);
    });

    /** @scenario Rows that are not charged are left out */
    it("leaves out unconfirmed rows, the customer's own model, other windows and organizations", async () => {
      const { repository } = await seeded();

      const groups = await repository.findGroups({
        tenantIds: [ids.projectA, ids.projectB],
        ...window,
      });

      const costs = groups.map((group) => group.costNanoUsd);
      expect(costs).not.toContain(999_999n);
      expect(costs).not.toContain(888_888n);
      expect(costs).not.toContain(777_777n);
      expect(costs).not.toContain(666_666n);
    });

    /** @scenario The total equals the sum billing makes over the same rows */
    it("totals the same nano-USD billing sums for every request type it counts", async () => {
      const { repository, spendEvents } = await seeded();
      const tenantIds = [ids.projectA, ids.projectB];

      const groups = await repository.findGroups({ tenantIds, ...window });
      const read = foldLangWatchModelsSpend({
        groups,
        coverage: "organization",
        projectNames: new Map(),
      });
      const [instant, pii, models] = await Promise.all(
        [INSTANT_EVAL_REQUEST_TYPE, "pii_redaction", "langwatch_models"].map((requestType) =>
          spendEvents.sumCostNanoUsdByRequestType({ tenantIds, requestType, ...window }),
        ),
      );

      expect(read).toBeDefined();
      expect(BigInt(Math.round(Number(read.totalUsd) * 1e9))).toBe(
        BigInt(instant! + pii! + models!),
      );
      expect(instant! + pii! + models!).toBe(55_000 + 1_100 + 130_000 + 7 + 48_050 + 22_100);
    });
  });
});
