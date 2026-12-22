/**
 * Describe it: proposing an evaluation from a plain description, and how it fails.
 * @see modules/evaluator/specs/evaluator-templates.feature
 */
import { ModelNotConfiguredError, type ModelProviderApi } from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { EvaluatorTemplateService } from "../evaluator-template.service.ts";

const DRAFT = {
  name: "Promised unavailable refund",
  question: "Did the agent promise a refund the policy does not allow?",
  reads: "input_output",
  prompt: "Answer true if the agent promised a refund.",
  reasons: [],
};

function serviceWith({
  enabled = true,
  answer,
}: {
  enabled?: boolean;
  answer: () => Promise<unknown>;
}) {
  const generateStructured = vi.fn(answer);
  const service = EvaluatorTemplateService.create({
    isEnabled: async () => enabled,
    models: createApiFixture<ModelProviderApi>({ generateStructured }),
  });
  return { service, generateStructured };
}

const INPUT = { projectId: "project-1", description: "refunds the policy does not allow" };

describe("EvaluatorTemplateService.propose()", () => {
  it("proposes an evaluation from the model's draft", async () => {
    const { service } = serviceWith({ answer: async () => DRAFT });

    await expect(service.propose(INPUT)).resolves.toMatchObject({
      name: "Promised unavailable refund",
    });
  });

  /** @scenario "Describe it is refused without the online evaluations editor" */
  it("refuses with the editor flag off and never calls the model", async () => {
    const { service, generateStructured } = serviceWith({
      enabled: false,
      answer: async () => DRAFT,
    });

    await expect(service.propose(INPUT)).rejects.toMatchObject({
      code: "evaluator_templates_not_enabled",
      httpStatus: 403,
    });
    expect(generateStructured).not.toHaveBeenCalled();
  });

  /** @scenario "A proposal the model could not write is an AI call failure" */
  it("refuses an answer outside the schema as a failure that a retry will not fix", async () => {
    const { service } = serviceWith({
      answer: async () => z.object({ answer: z.string() }).parse({}),
    });

    await expect(service.propose(INPUT)).rejects.toMatchObject({
      code: "ai_call_failed",
      retryable: false,
      meta: { featureKey: "evaluator.propose", featureDisplayName: "Describe an evaluation" },
    });
  });

  /** @scenario "A proposal the model could not write is an AI call failure" */
  it("refuses a provider outage as a retryable AI call failure", async () => {
    const { service } = serviceWith({
      answer: async () => {
        throw new Error("upstream connection reset");
      },
    });

    await expect(service.propose(INPUT)).rejects.toMatchObject({
      code: "ai_call_failed",
      retryable: true,
      originalErrorMessage: "upstream connection reset",
    });
  });

  /** @scenario "A proposal the model could not write is an AI call failure" */
  it("keeps a provider's own refusal as not retryable", async () => {
    const { service } = serviceWith({
      answer: async () => {
        throw Object.assign(new Error("invalid request"), { isRetryable: false });
      },
    });

    await expect(service.propose(INPUT)).rejects.toMatchObject({
      code: "ai_call_failed",
      retryable: false,
    });
  });

  it("passes a handled refusal through as it is", async () => {
    const { service } = serviceWith({
      answer: async () => {
        throw new ModelNotConfiguredError({
          featureKey: "evaluator.propose",
          role: "FAST",
          featureDisplayName: "Describe an evaluation",
          projectId: "project-1",
        });
      },
    });

    await expect(service.propose(INPUT)).rejects.toBeInstanceOf(ModelNotConfiguredError);
  });
});
