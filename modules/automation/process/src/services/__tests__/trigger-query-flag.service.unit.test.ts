/**
 * The query flag is read on every settled trace and evaluation event of a project with a query.
 * Spec: modules/automation/specs/trigger-query.feature.
 */
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { TriggerQueryFlagService } from "../trigger-query-flag.service.ts";

function service(input: { failFirst?: boolean; storeFailsFirst?: boolean } = {}) {
  let flagReads = 0;
  let reads = 0;
  let clock = 1_000;
  const flag = TriggerQueryFlagService.create({
    projects: createApiFixture<ProjectApi>({
      findOrganizationId: async () => {
        reads++;
        if (input.failFirst && reads === 1) throw new Error("Postgres timed out");
        return "organization-1";
      },
    }),
    flags: createApiFixture<FeatureFlagApi>({
      resolveEnabledState: async () => {
        flagReads++;
        return input.storeFailsFirst && flagReads === 1 ? "unreadable" : "on";
      },
    }),
    now: () => clock,
  });
  return {
    flag,
    reads: () => reads,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("TriggerQueryFlagService", () => {
  /** @scenario "The query flag is read once per project for a short while" */
  it("reuses a project's answer until it expires", async () => {
    const { flag, reads, advance } = service();

    await expect(flag.isOn("project-1")).resolves.toBe(true);
    await expect(flag.isOn("project-1")).resolves.toBe(true);
    expect(reads()).toBe(1);

    advance(31_000); // past the service's 30 s reuse window

    await flag.isOn("project-1");
    expect(reads()).toBe(2);
  });

  /** @scenario "The query flag is read once per project for a short while" */
  it("reads an unreadable flag as off without keeping that answer", async () => {
    const { flag, reads } = service({ failFirst: true });

    await expect(flag.isOn("project-1")).resolves.toBe(false);
    await expect(flag.isOn("project-1")).resolves.toBe(true);
    expect(reads()).toBe(2);
  });

  /** @scenario "A window settled while the flag cannot be read is delivered again" */
  it("reads a flag store that cannot be read as unreadable, never as off", async () => {
    const { flag } = service({ storeFailsFirst: true });

    await expect(flag.readState("project-1")).resolves.toBe("unreadable");
    await expect(flag.readState("project-1")).resolves.toBe("on");
  });
});
