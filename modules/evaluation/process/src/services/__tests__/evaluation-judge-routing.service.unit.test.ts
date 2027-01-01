import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { describe, expect, it, vi } from "vitest";

import { EvaluationJudgeRoutingService } from "../evaluation-judge-routing.service.ts";

const CLASSIFIER_ONLY = "instant_evals_hosted_classifier_only";

function buildRouting({ isClassifierOnly = false }: { isClassifierOnly?: boolean } = {}) {
  const isEnabled = vi.fn<FeatureFlagApi["isEnabled"]>(
    async (flag) => flag !== CLASSIFIER_ONLY || isClassifierOnly,
  );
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

  /** @scenario "A run and an evaluator of the organization are priced unrouted" */
  it("never routes an organization kept on the hosted classifier", async () => {
    const { routing } = buildRouting({ isClassifierOnly: true });
    const target = { projectId: "proj-1", organizationId: "org-1" };

    await expect(routing.isRouted(target)).resolves.toBe(false);
    await expect(routing.isInstantRouted(target)).resolves.toBe(false);
    await expect(routing.isInstantRouted({ ...target, isEveryCall: true })).resolves.toBe(false);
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

  it("reads whether the organization has LangWatch Judge", async () => {
    const { routing, isEnabled } = buildRouting();

    await expect(
      routing.isLangWatchJudgeOn({ projectId: "proj-1", organizationId: "org-1" }),
    ).resolves.toBe(true);
    expect(isEnabled).toHaveBeenCalledWith("release_langwatch_judge_preview", {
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
