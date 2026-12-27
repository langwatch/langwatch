/**
 * @vitest-environment node
 * Redaction batches Presidio read, tallied per organization, PII level and reason.
 * Spec: modules/data-privacy/specs/pii-redaction-outcome-tally.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryPiiRedactionOutcomeRepository } from "../../repositories/memory/memory.pii-redaction-outcome.repository.ts";
import { PiiPresidioTallyService } from "../pii-presidio-tally.service.ts";
import { PiiRedactionOutcomeTallyService } from "../pii-redaction-outcome-tally.service.ts";

const DAY = Date.UTC(2026, 11, 28);
const RANGE = { since: DAY, until: DAY + 1 };
const SCOPE = {
  organizationId: "organization-acme",
  teamId: "team-acme",
  departmentId: null,
  isPersonal: false,
};

function setup() {
  const reads: string[] = [];
  const outcomes = PiiRedactionOutcomeTallyService.create({
    repository: MemoryPiiRedactionOutcomeRepository.create(),
    now: () => DAY,
  });
  const tally = PiiPresidioTallyService.create({
    scopes: {
      getScopeFacts: async ({ projectId }) => {
        reads.push(projectId);
        if (projectId === "project-gone") throw new Error("not found");
        return { ...SCOPE, projectId };
      },
    },
    outcomes,
  });
  return { outcomes, reads, tally };
}

describe("given batches Presidio read", () => {
  /** @scenario "A batch Presidio reads is tallied per organization, level and reason" */
  it("sums one organization's batches of one level and reason, apart from Strict outcomes", async () => {
    const { outcomes, reads, tally } = setup();
    const batch = { projectId: "project-acme", level: "custom", reason: "level_not_strict" };

    await tally.count({ ...batch, texts: ["abc", "de"] });
    await tally.count({ ...batch, texts: ["fghi"] });

    await expect(outcomes.findUsage(RANGE)).resolves.toEqual([
      expect.objectContaining({
        organizationId: "organization-acme",
        use: "presidio",
        outcome: "custom:level_not_strict",
        batches: 2,
        texts: 3,
        characters: 9,
      }),
    ]);
    await expect(outcomes.findOutcomes(RANGE)).resolves.toEqual([]);
    expect(reads).toEqual(["project-acme"]);
  });

  /** @scenario "A Presidio batch whose organization cannot be read is left out of the tally" */
  it("tallies nothing for a batch with no project or an unreadable one", async () => {
    const { outcomes, tally } = setup();
    const batch = { level: "custom", reason: "level_not_strict", texts: ["abc"] };

    await tally.count({ ...batch, projectId: undefined });
    await tally.count({ ...batch, projectId: "project-gone" });

    await expect(outcomes.findUsage(RANGE)).resolves.toEqual([]);
  });
});
