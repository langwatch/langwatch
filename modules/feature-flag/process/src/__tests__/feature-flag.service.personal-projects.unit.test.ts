/** The personal projects overseer flag (ADR-272) through the real service, as operators turn it. */
import { describe, expect, it, vi } from "vitest";

import {
  createFeatureFlagTestService,
  resolveTestFeatureFlagConfig,
} from "../app/__tests__/feature-flag.fixture.ts";

const key = "personal_projects_overseer";
const lastEditedBy = "operator-1";
const at = (organizationId: string) => ({ kind: "organization", organizationId }) as const;
const rule = (organizationId: string, enabled: boolean) => ({
  match: { organizationId },
  enabled,
});

const buildGraph = (environment: Record<string, string> = {}) =>
  createFeatureFlagTestService({ config: resolveTestFeatureFlagConfig(environment) });

describe("the personal_projects_overseer flag", () => {
  it("is off where nobody has set it", async () => {
    const { service } = buildGraph();

    expect(await service.resolveEnabledState(key, at("org-acme"))).toBe("off");
  });

  /** @scenario "PP14b One organisation's switch leaves the others as they are" */
  it("turns on for one organization by its own rule, and for no other", async () => {
    const { service } = buildGraph();
    await service.setRules({ key, rules: [rule("org-acme", true)], lastEditedBy });

    expect(await service.resolveEnabledState(key, at("org-acme"))).toBe("on");
    expect(await service.resolveEnabledState(key, at("org-birch"))).toBe("off");
  });

  /** @scenario "PP14b One organisation's switch leaves the others as they are" */
  it("stays off for one organization by its own rule while on for the rest", async () => {
    const { service } = buildGraph();
    await service.setRules({ key, rules: [rule("org-acme", false)], lastEditedBy });
    await service.setEnabled({ key, enabled: true, lastEditedBy });

    expect(await service.resolveEnabledState(key, at("org-acme"))).toBe("off");
    expect(await service.resolveEnabledState(key, at("org-birch"))).toBe("on");
  });

  it("says it is unreadable, rather than off, when the store cannot be read", async () => {
    const { service, repository } = buildGraph();
    vi.spyOn(repository, "findByKey").mockRejectedValue(new Error("offline"));

    expect(await service.resolveEnabledState(key, at("org-acme"))).toBe("unreadable");
    expect(await service.isEnabled(key, at("org-acme"))).toBe(false);
  });

  it("can be turned on for a whole install by its environment setting", async () => {
    const { service } = buildGraph({ [key.toUpperCase()]: "1" });

    expect(await service.resolveEnabledState(key, at("org-acme"))).toBe("on");
  });
});
