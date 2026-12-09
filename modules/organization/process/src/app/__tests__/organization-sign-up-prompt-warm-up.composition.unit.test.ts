/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * The screening prompt read once as an api process starts, without waiting on it (ADR-223).
 */
import {
  SIGN_UP_DECISION_CLOUD_PROMPT_PROJECT,
  SIGN_UP_DECISION_PROMPT_HANDLE,
  SIGN_UP_DECISION_PROMPT_TAG,
} from "@langwatch/organization-contract";
import { ResourceScope, type ServerRole } from "@langwatch/process";
import { describe, expect, it } from "vitest";

import { MemorySignUpDecisionPromptChannel } from "../../channels/memory/memory.sign-up-decision-prompt.channel.ts";
import { OrganizationModule } from "../organization.app.ts";
import { organizationModuleSetup } from "./support/organization-module-setup.ts";

const WARM_UP = "sign-up decision prompt warm-up";

/** OrganizationModule on LangWatch Cloud with the model on, and the services it owns. */
async function started({
  role,
  screening = "enforce",
  screeningModel = "enforce",
}: {
  role: ServerRole;
  screening?: "off" | "watch" | "enforce";
  screeningModel?: "off" | "watch" | "enforce";
}) {
  const base = organizationModuleSetup();
  const prompts = MemorySignUpDecisionPromptChannel.create();
  prompts.publish({
    projectId: SIGN_UP_DECISION_CLOUD_PROMPT_PROJECT,
    handle: SIGN_UP_DECISION_PROMPT_HANDLE,
    tag: SIGN_UP_DECISION_PROMPT_TAG,
    text: "{}",
    version: 2,
  });
  const resources = new ResourceScope();
  await OrganizationModule.create({
    ...base,
    role,
    resources,
    channels: { ...base.channels, signUpDecisionPrompt: prompts },
    config: {
      ...base.config,
      isSaas: true,
      signUp: { ...base.config.signUp, screening, screeningModel },
    },
  });
  return { prompts, services: resources.sealServices() };
}

describe("OrganizationModule sign-up prompt warm-up", () => {
  describe("when an api process starts", () => {
    /** @scenario "Each api process reads the prompt once as it starts, without waiting on it" */
    it("reads the prompt once without waiting on the read", async () => {
      const { prompts, services } = await started({ role: "api" });
      const release = prompts.stall();
      const warmUp = services.find((service) => service.name === WARM_UP);

      try {
        expect(warmUp?.start()).toBeUndefined();
        expect(prompts.asked).toEqual([
          {
            projectId: SIGN_UP_DECISION_CLOUD_PROMPT_PROJECT,
            handle: SIGN_UP_DECISION_PROMPT_HANDLE,
            tag: SIGN_UP_DECISION_PROMPT_TAG,
          },
        ]);
      } finally {
        release();
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    });
  });

  describe.each([
    { screening: "off", screeningModel: "enforce" },
    { screening: "enforce", screeningModel: "off" },
  ] as const)(
    "when an api process starts with screening $screening and the model $screeningModel",
    (modes) => {
      /** @scenario "Each api process reads the prompt once as it starts, without waiting on it" */
      it("registers no warm-up and reads nothing", async () => {
        const { prompts, services } = await started({ role: "api", ...modes });

        for (const service of services) await service.start();

        expect(services.some((service) => service.name === WARM_UP)).toBe(false);
        expect(prompts.asked).toEqual([]);
      });
    },
  );

  describe("when a worker process starts", () => {
    /** @scenario "Each api process reads the prompt once as it starts, without waiting on it" */
    it("reads nothing", async () => {
      const { prompts, services } = await started({ role: "worker" });

      for (const service of services) await service.start();

      expect(prompts.asked).toEqual([]);
    });
  });
});
