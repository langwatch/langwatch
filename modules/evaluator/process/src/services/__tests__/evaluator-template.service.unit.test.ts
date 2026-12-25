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
};

/** An error as the model library throws it, told apart by its name. */
function libraryError({
  name,
  message,
  ...fields
}: {
  name: string;
  message: string;
  isRetryable?: boolean;
  lastError?: unknown;
}): Error {
  return Object.assign(new Error(message), { name, ...fields });
}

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

describe("EvaluatorTemplateService.findAll()", () => {
  /** @scenario "Decision templates still answer the reasons field, empty" */
  it("answers every decision template with an empty list of reasons", async () => {
    const { service } = serviceWith({ answer: async () => DRAFT });

    const templates = await service.findAll({ projectId: "project-1" });

    const decisions = templates.filter(({ judge }) => judge.engine === "decision");
    expect(decisions.length).toBeGreaterThan(0);
    for (const { judge } of decisions) expect(judge).toMatchObject({ reasons: [] });
  });
});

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
      tips: ["Proposals come with the online evaluation editor; ask LangWatch to turn it on"],
      docsUrl: "https://docs.langwatch.ai/evaluations/evaluators/list",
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
  it.each(["name", "question", "prompt"])("refuses a draft with a blank %s", async (field) => {
    const { service } = serviceWith({ answer: async () => ({ ...DRAFT, [field]: "  " }) });

    await expect(service.propose(INPUT)).rejects.toMatchObject({
      code: "ai_call_failed",
      retryable: false,
    });
  });

  /** @scenario "A proposal the model could not write is an AI call failure" */
  it.each([
    "No object generated: could not parse the response.",
    "No object generated: response did not match schema.",
  ])("refuses an answer the library could not read as not retryable: %s", async (message) => {
    const { service } = serviceWith({
      answer: async () => {
        throw libraryError({ name: "AI_NoObjectGeneratedError", message });
      },
    });

    await expect(service.propose(INPUT)).rejects.toMatchObject({
      code: "ai_call_failed",
      retryable: false,
      originalErrorMessage: "The model answered without a valid proposal",
    });
  });

  /** @scenario "A proposal the model could not write is an AI call failure" */
  it("refuses a provider timeout as a retryable AI call failure", async () => {
    const { service } = serviceWith({
      answer: async () => {
        throw new DOMException("The operation timed out", "TimeoutError");
      },
    });

    await expect(service.propose(INPUT)).rejects.toMatchObject({
      code: "ai_call_failed",
      retryable: true,
    });
  });

  /** @scenario "A failure of LangWatch's own while proposing is not blamed on the model" */
  it("passes an infrastructure failure through as it is", async () => {
    const outage = new Error("Can't reach database server");
    const { service } = serviceWith({
      answer: async () => {
        throw outage;
      },
    });

    await expect(service.propose(INPUT)).rejects.toBe(outage);
  });

  /** @scenario "A proposal the model could not write is an AI call failure" */
  it("refuses a provider outage as a retryable AI call failure", async () => {
    const { service } = serviceWith({
      answer: async () => {
        throw libraryError({
          name: "AI_APICallError",
          message: "upstream connection reset",
          isRetryable: true,
        });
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
        throw libraryError({
          name: "AI_RetryError",
          message: "Failed after 2 attempts",
          lastError: libraryError({
            name: "AI_APICallError",
            message: "invalid request",
            isRetryable: false,
          }),
        });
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
