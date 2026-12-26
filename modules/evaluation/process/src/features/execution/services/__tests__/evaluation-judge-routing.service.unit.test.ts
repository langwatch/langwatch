import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { describe, expect, it, vi } from "vitest";

import { EvaluationJudgeRoutingService } from "../evaluation-judge-routing.service.ts";

function buildRouting() {
  const isEnabled = vi.fn<FeatureFlagApi["isEnabled"]>().mockResolvedValue(true);
  const routing = EvaluationJudgeRoutingService.create({ flags: { isEnabled } });
  return { routing, isEnabled };
}

describe("EvaluationJudgeRoutingService", () => {
  /** @scenario "An LLM judge on LangWatch Evals (preview) is routed when the flag is on" */
  it("reads the router flag for the project within its organization", async () => {
    const { routing, isEnabled } = buildRouting();

    await expect(routing.isRouted({ projectId: "proj-1", organizationId: "org-1" })).resolves.toBe(
      true,
    );
    expect(isEnabled).toHaveBeenCalledWith("release_instant_evals_judge_router", {
      kind: "project",
      projectId: "proj-1",
      organizationId: "org-1",
    });
  });

  it("never routes a project with no organization", async () => {
    const { routing, isEnabled } = buildRouting();

    await expect(
      routing.isRouted({ projectId: "proj-1", organizationId: undefined }),
    ).resolves.toBe(false);
    expect(isEnabled).not.toHaveBeenCalled();
  });

  it("reads the hosted switch for the project within its organization", async () => {
    const { routing, isEnabled } = buildRouting();

    await expect(
      routing.isHostedOff({ projectId: "proj-1", organizationId: "org-1" }),
    ).resolves.toBe(true);
    expect(isEnabled).toHaveBeenCalledWith("instant_evals_hosted_disabled", {
      kind: "project",
      projectId: "proj-1",
      organizationId: "org-1",
    });
  });

  it("never reads the hosted switch for a project with no organization", async () => {
    const { routing, isEnabled } = buildRouting();

    await expect(
      routing.isHostedOff({ projectId: "proj-1", organizationId: undefined }),
    ).resolves.toBe(false);
    expect(isEnabled).not.toHaveBeenCalled();
  });

  /** @scenario "With the routed Instant flag a yes or no judge on LangWatch Instant sends the search route" */
  it("reads the routed Instant flag for the project within its organization", async () => {
    const { routing, isEnabled } = buildRouting();

    await expect(
      routing.isInstantRouted({ projectId: "proj-1", organizationId: "org-1" }),
    ).resolves.toBe(true);
    expect(isEnabled).toHaveBeenCalledWith("release_instant_evals_routed", {
      kind: "project",
      projectId: "proj-1",
      organizationId: "org-1",
    });
  });

  /** @scenario "With the every-call flag a score or category judge sends the search route" */
  it("reads the every-call flag for the project within its organization", async () => {
    const { routing, isEnabled } = buildRouting();

    await expect(
      routing.isInstantRouted({ projectId: "proj-1", organizationId: "org-1", isEveryCall: true }),
    ).resolves.toBe(true);
    expect(isEnabled).toHaveBeenCalledWith("release_instant_evals_routed_every_call", {
      kind: "project",
      projectId: "proj-1",
      organizationId: "org-1",
    });
  });

  it("never reads the routed Instant flag for a project with no organization", async () => {
    const { routing, isEnabled } = buildRouting();

    await expect(
      routing.isInstantRouted({ projectId: "proj-1", organizationId: undefined }),
    ).resolves.toBe(false);
    expect(isEnabled).not.toHaveBeenCalled();
  });
});
