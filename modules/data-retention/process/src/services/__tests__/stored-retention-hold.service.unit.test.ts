/** @see modules/data-retention/specs/retention-rewrite-hold.feature */
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import { createDataRetentionTestFlags } from "../../app/__tests__/data-retention.fixture.ts";
import { MemoryRetroactiveRetentionRepository } from "../../repositories/memory/memory.retroactive-retention.repository.ts";
import { StoredRetentionHoldService } from "../stored-retention-hold.service.ts";

describe("given stored retention rewrites are held", () => {
  describe("when a waiting command asks more than once", () => {
    /** @scenario "A held change is logged once" */
    it("warns once per change, naming who waits and on which server", () => {
      const { logger, lines } = createTestLogger();
      const hold = StoredRetentionHoldService.create({
        featureFlags: createDataRetentionTestFlags({ state: "on" }),
        targets: MemoryRetroactiveRetentionRepository.create(),
        logger,
      });
      const change = {
        organizationId: "organization-1",
        projectId: "project-1",
        category: "traces",
        mode: "raise",
        extensionId: "save-1",
      } as const;

      hold.noteHeld(change);
      hold.noteHeld(change);
      hold.noteHeld({ ...change, category: "scenarios" });

      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatchObject({ level: 40, ...change, clickhouseServer: "shared" });
      expect(lines[1]).toMatchObject({ category: "scenarios" });
    });
  });
});
