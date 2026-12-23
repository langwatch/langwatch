/** The personal projects overseer flag through the real service, as operators turn it. */
import { describe, expect, it, vi } from "vitest";

import { createFeatureFlagTestService } from "../app/__tests__/feature-flag.fixture.ts";

const key = "personal_projects_overseer";
const at = (organizationId: string) => ({ kind: "organization", organizationId }) as const;

describe("the personal_projects_overseer flag", () => {
  it("is off where nobody has set it", async () => {
    const { service } = createFeatureFlagTestService();

    expect(await service.isEnabled(key, at("org-acme"))).toBe(false);
  });

  it("turns on for one organization by its own rule, and for no other", async () => {
    const { service } = createFeatureFlagTestService();
    await service.setRules({
      key,
      rules: [{ match: { organizationId: "org-acme" }, enabled: true }],
      lastEditedBy: "operator-1",
    });

    expect(await service.isEnabled(key, at("org-acme"))).toBe(true);
    expect(await service.isEnabled(key, at("org-birch"))).toBe(false);
  });

  it("answers off when the store cannot be read", async () => {
    const { service, repository } = createFeatureFlagTestService();
    vi.spyOn(repository, "findByKey").mockRejectedValue(new Error("offline"));

    expect(await service.isEnabled(key, at("org-acme"))).toBe(false);
  });
});
