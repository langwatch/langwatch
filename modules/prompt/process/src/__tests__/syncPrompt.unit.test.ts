import type { getLatestConfigVersionSchema } from "@langwatch/prompt-contract";
import { NotFoundError } from "@langwatch/prompt-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";

import { createPromptServiceForTest } from "../repositories/prisma/__tests__/prompt-service.test-fixture.ts";
import { type PromptService, type VersionedPrompt } from "../services/prompt.service.ts";

type SyncConfigData = z.infer<ReturnType<typeof getLatestConfigVersionSchema>>["configData"];

/**
 * Tests for syncPrompt covering:
 * - Root Cause 1: remoteConfigData must include ALL sampling parameters
 * - Root Cause 3: double transformToDbFormat on create path
 */
describe("PromptService", () => {
  describe("syncPrompt()", () => {
    let promptService: PromptService;
    let compareConfigContent: ReturnType<typeof vi.spyOn>;

    const projectId = "project-1";
    const organizationId = "org-1";

    /**
     * Build a VersionedPrompt with all sampling parameters populated.
     */
    function buildExistingPrompt(overrides: Partial<VersionedPrompt> = {}): VersionedPrompt {
      return {
        id: "config-1",
        name: "test-prompt",
        handle: "test-prompt",
        scope: "PROJECT" as const,
        version: 1,
        versionId: "version-1",
        versionCreatedAt: new Date(),
        model: "gpt-4",
        temperature: 0.7,
        maxTokens: 1000,
        topP: 0.9,
        frequencyPenalty: 0.5,
        presencePenalty: 0.3,
        seed: 42,
        topK: 40,
        minP: 0.1,
        repetitionPenalty: 1.1,
        reasoning: "medium",
        verbosity: "normal",
        prompt: "You are a helpful assistant",
        projectId,
        organizationId,
        messages: [
          { role: "system", content: "You are a helpful assistant" },
          { role: "user", content: "Hello {{input}}" },
        ],
        inputs: [{ identifier: "input", type: "str" as const }],
        outputs: [{ identifier: "output", type: "str" as const }],
        authorId: null,
        updatedAt: new Date(),
        createdAt: new Date(),
        tags: [],
        parameters: {},
        ...overrides,
      };
    }

    beforeEach(() => {
      vi.clearAllMocks();

      promptService = createPromptServiceForTest();
      compareConfigContent = vi.spyOn(promptService.repository, "compareConfigContent");
    });

    describe("when remote prompt exists with all sampling parameters and local matches", () => {
      it("returns up_to_date when max_tokens, top_p, and other params match", async () => {
        const existingPrompt = buildExistingPrompt();

        // Spy on getPromptByIdOrHandle to return our prompt with all params
        vi.spyOn(promptService.reads, "getPromptByIdOrHandle").mockResolvedValue(existingPrompt);

        // The local config data matches what the server has (in snake_case DB format)
        const localConfigData: SyncConfigData = {
          model: "gpt-4",
          prompt: "You are a helpful assistant",
          messages: [{ role: "user" as const, content: "Hello {{input}}" }],
          inputs: [{ identifier: "input", type: "str" }],
          outputs: [{ identifier: "output", type: "str" }],
          temperature: 0.7,
          max_tokens: 1000,
          top_p: 0.9,
          frequency_penalty: 0.5,
          presence_penalty: 0.3,
          seed: 42,
          top_k: 40,
          min_p: 0.1,
          repetition_penalty: 1.1,
          reasoning: "medium",
          verbosity: "normal",
        };

        // The comparison should see them as equal
        compareConfigContent.mockReturnValue({ isEqual: true });

        const result = await promptService.syncPrompt({
          idOrHandle: "test-prompt",
          localConfigData,
          localVersion: 1,
          projectId,
          organizationId,
        });

        expect(result.action).toBe("up_to_date");

        // Verify that compareConfigContent was called with remoteConfigData
        // that includes ALL sampling parameters, not just temperature
        const [, remoteArg] = compareConfigContent.mock.calls[0]!;
        expect(remoteArg).toHaveProperty("max_tokens", 1000);
        expect(remoteArg).toHaveProperty("top_p", 0.9);
        expect(remoteArg).toHaveProperty("frequency_penalty", 0.5);
        expect(remoteArg).toHaveProperty("presence_penalty", 0.3);
        expect(remoteArg).toHaveProperty("seed", 42);
        expect(remoteArg).toHaveProperty("top_k", 40);
        expect(remoteArg).toHaveProperty("min_p", 0.1);
        expect(remoteArg).toHaveProperty("repetition_penalty", 1.1);
        expect(remoteArg).toHaveProperty("reasoning", "medium");
        expect(remoteArg).toHaveProperty("verbosity", "normal");
      });
    });

    describe("when remote prompt exists with only some sampling params defined", () => {
      it("excludes undefined sampling parameters from remoteConfigData", async () => {
        const existingPrompt = buildExistingPrompt({
          maxTokens: undefined,
          topP: undefined,
          frequencyPenalty: undefined,
          presencePenalty: undefined,
          seed: undefined,
          topK: undefined,
          minP: undefined,
          repetitionPenalty: undefined,
          reasoning: undefined,
          verbosity: undefined,
        });

        vi.spyOn(promptService.reads, "getPromptByIdOrHandle").mockResolvedValue(existingPrompt);

        const localConfigData: SyncConfigData = {
          model: "gpt-4",
          prompt: "You are a helpful assistant",
          messages: [{ role: "user" as const, content: "Hello {{input}}" }],
          inputs: [{ identifier: "input", type: "str" }],
          outputs: [{ identifier: "output", type: "str" }],
          temperature: 0.7,
        };

        compareConfigContent.mockReturnValue({ isEqual: true });

        await promptService.syncPrompt({
          idOrHandle: "test-prompt",
          localConfigData,
          localVersion: 1,
          projectId,
          organizationId,
        });

        // remoteConfigData should NOT include undefined fields (to avoid false diffs)
        const [, remoteArg] = compareConfigContent.mock.calls[0]!;
        expect(remoteArg).not.toHaveProperty("max_tokens");
        expect(remoteArg).not.toHaveProperty("top_p");
        expect(remoteArg).not.toHaveProperty("frequency_penalty");
        expect(remoteArg).not.toHaveProperty("presence_penalty");
        expect(remoteArg).not.toHaveProperty("seed");
      });
    });

    describe("when local content differs from remote and no commit message is provided", () => {
      /** @scenario "Syncing local changes without a commit message describes what changed" */
      it("describes the changed fields instead of a generic message", async () => {
        const existingPrompt = buildExistingPrompt();

        vi.spyOn(promptService.reads, "getPromptByIdOrHandle").mockResolvedValue(existingPrompt);

        const updateSpy = vi
          .spyOn(promptService.writes, "updatePrompt")
          .mockResolvedValue(existingPrompt);

        compareConfigContent.mockReturnValue({
          isEqual: false,
          differences: ["model: gpt-4 → gpt-5-mini", "temperature: 0.7 → 0.3"],
        });

        const localConfigData: SyncConfigData = {
          model: "gpt-5-mini",
          prompt: "You are a helpful assistant",
          messages: [{ role: "user" as const, content: "Hello {{input}}" }],
          inputs: [{ identifier: "input", type: "str" }],
          outputs: [{ identifier: "output", type: "str" }],
          temperature: 0.3,
        };

        const result = await promptService.syncPrompt({
          idOrHandle: "test-prompt",
          localConfigData,
          localVersion: 1,
          projectId,
          organizationId,
        });

        expect(result.action).toBe("updated");
        expect(updateSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              commitMessage:
                "Updated from local file (model: gpt-4 → gpt-5-mini; temperature: 0.7 → 0.3)",
            }),
          }),
        );
      });

      it("keeps the caller's commit message when one is provided", async () => {
        const existingPrompt = buildExistingPrompt();

        vi.spyOn(promptService.reads, "getPromptByIdOrHandle").mockResolvedValue(existingPrompt);

        const updateSpy = vi
          .spyOn(promptService.writes, "updatePrompt")
          .mockResolvedValue(existingPrompt);

        compareConfigContent.mockReturnValue({
          isEqual: false,
          differences: ["model: gpt-4 → gpt-5-mini"],
        });

        const localConfigData: SyncConfigData = {
          model: "gpt-5-mini",
          prompt: "You are a helpful assistant",
          messages: [{ role: "user" as const, content: "Hello {{input}}" }],
          inputs: [{ identifier: "input", type: "str" }],
          outputs: [{ identifier: "output", type: "str" }],
          temperature: 0.7,
        };

        await promptService.syncPrompt({
          idOrHandle: "test-prompt",
          localConfigData,
          localVersion: 1,
          projectId,
          organizationId,
          commitMessage: "Switch to the cheaper model",
        });

        expect(updateSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              commitMessage: "Switch to the cheaper model",
            }),
          }),
        );
      });

      it("describes runtime-parameter changes even when config content is unchanged", async () => {
        const existingPrompt = buildExistingPrompt({
          parameters: { max_tokens: 500 },
        });

        vi.spyOn(promptService.reads, "getPromptByIdOrHandle").mockResolvedValue(existingPrompt);

        const updateSpy = vi
          .spyOn(promptService.writes, "updatePrompt")
          .mockResolvedValue(existingPrompt);

        // Config content itself is identical - only runtime parameters differ.
        compareConfigContent.mockReturnValue({ isEqual: true });

        const localConfigData: SyncConfigData = {
          model: "gpt-4",
          prompt: "You are a helpful assistant",
          messages: [{ role: "user" as const, content: "Hello {{input}}" }],
          inputs: [{ identifier: "input", type: "str" }],
          outputs: [{ identifier: "output", type: "str" }],
          temperature: 0.7,
        };

        const result = await promptService.syncPrompt({
          idOrHandle: "test-prompt",
          localConfigData,
          localVersion: 1,
          projectId,
          organizationId,
          parameters: { max_tokens: 1000 },
        });

        expect(result.action).toBe("updated");
        expect(updateSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              commitMessage: "Updated from local file (max_tokens: 1000 → 500)",
            }),
          }),
        );
      });
    });

    describe("when the caller asks to be told before a write", () => {
      const localConfigData: SyncConfigData = {
        model: "gpt-4",
        prompt: "You are a helpful assistant",
        messages: [{ role: "user" as const, content: "Hello {{input}}" }],
        inputs: [{ identifier: "input", type: "str" }],
        outputs: [{ identifier: "output", type: "str" }],
        temperature: 0.7,
      };
      const saved = buildExistingPrompt({ version: 2 });

      /** @scenario A sync that writes nothing says nothing of the model */
      it.each([
        { action: "created", localVersion: undefined, same: false, told: [undefined] },
        { action: "updated", localVersion: 2, same: false, told: [saved] },
        { action: "up_to_date", localVersion: 2, same: true, told: [] },
        { action: "conflict", localVersion: 1, same: false, told: [] },
      ])("tells it once for a write and never for $action without one", async (row) => {
        const read = vi.spyOn(promptService.reads, "getPromptByIdOrHandle");
        if (row.action === "created") {
          read.mockRejectedValue(new NotFoundError("Prompt config not found."));
        } else {
          read.mockResolvedValue(saved);
        }
        vi.spyOn(promptService.writes, "createPrompt").mockResolvedValue(saved);
        vi.spyOn(promptService.writes, "updatePrompt").mockResolvedValue(saved);
        vi.spyOn(promptService.repository, "findConfigVersionByNumber").mockRejectedValue(
          new NotFoundError("Prompt config version not found."),
        );
        compareConfigContent.mockReturnValue(
          row.same ? { isEqual: true } : { isEqual: false, differences: ["prompt changed"] },
        );
        const beforeSave = vi.fn<(prompt: VersionedPrompt | undefined) => Promise<void>>();

        const { action } = await promptService.syncPrompt({
          idOrHandle: "test-prompt",
          localConfigData,
          localVersion: row.localVersion,
          projectId,
          organizationId,
          beforeSave,
        });

        expect(action).toBe(row.action);
        expect(beforeSave.mock.calls).toEqual(row.told.map((prompt) => [prompt]));
      });

      /** @scenario A sync that writes nothing says nothing of the model */
      it("does not tell it when an unchanged file on a stopped model is behind the server", async () => {
        vi.spyOn(promptService.reads, "getPromptByIdOrHandle").mockResolvedValue(
          buildExistingPrompt({ version: 2, model: "openai/gpt-6-luna" }),
        );
        const stopped = { ...localConfigData, model: "openai/gpt-5" };
        vi.spyOn(promptService.repository, "findConfigVersionByNumber").mockResolvedValue({
          id: "version-1",
          version: 1,
          commitMessage: null,
          authorId: null,
          configId: "config-1",
          configData: stopped,
          schemaVersion: "1.0",
          runtimeParameters: {},
          createdAt: new Date(),
          projectId,
        });
        // The file differs from version 2 on the server and not from version 1, its own base.
        compareConfigContent.mockImplementation((_local: unknown, other: { model: string }) =>
          other.model === stopped.model
            ? { isEqual: true }
            : { isEqual: false, differences: ["model"] },
        );
        const beforeSave = vi.fn<() => Promise<void>>();

        const { action } = await promptService.syncPrompt({
          idOrHandle: "test-prompt",
          localConfigData: stopped,
          localVersion: 1,
          projectId,
          organizationId,
          beforeSave,
        });

        expect(action).toBe("up_to_date");
        expect(beforeSave).not.toHaveBeenCalled();
      });

      it("writes nothing when the caller refuses", async () => {
        vi.spyOn(promptService.reads, "getPromptByIdOrHandle").mockResolvedValue(saved);
        const update = vi.spyOn(promptService.writes, "updatePrompt");
        compareConfigContent.mockReturnValue({ isEqual: false, differences: ["model changed"] });

        await expect(
          promptService.syncPrompt({
            idOrHandle: "test-prompt",
            localConfigData,
            localVersion: 2,
            projectId,
            organizationId,
            beforeSave: () => Promise.reject(new Error("refused")),
          }),
        ).rejects.toThrow("refused");
        expect(update).not.toHaveBeenCalled();
      });
    });

    describe("when prompt does not exist and is created", () => {
      it("does not double-transform camelCase params through transformToDbFormat", async () => {
        vi.spyOn(promptService.reads, "getPromptByIdOrHandle").mockRejectedValue(
          new NotFoundError("Prompt config not found."),
        );

        const createdPrompt = buildExistingPrompt({ version: 1 });
        const createSpy = vi
          .spyOn(promptService.writes, "createPrompt")
          .mockResolvedValue(createdPrompt);

        const localConfigData: SyncConfigData = {
          model: "gpt-4",
          prompt: "You are a helpful assistant",
          messages: [{ role: "user" as const, content: "Hello {{input}}" }],
          inputs: [{ identifier: "input", type: "str" }],
          outputs: [{ identifier: "output", type: "str" }],
          temperature: 0.7,
          max_tokens: 1000,
        };

        await promptService.syncPrompt({
          idOrHandle: "test-prompt",
          localConfigData,
          projectId,
          organizationId,
        });

        // createPrompt should receive camelCase params (since createPrompt
        // internally calls transformToDbFormat). The data must NOT already be
        // snake_case'd, otherwise max_tokens becomes undefined after the
        // double transform.
        expect(createSpy).toHaveBeenCalledTimes(1);
        const createArgs = createSpy.mock.calls[0]![0];

        // After transformToDbFormat, snake_case keys like max_tokens should be
        // passed through. The key check is that max_tokens/maxTokens is present
        // in some form and not lost.
        const hasMaxTokens = "maxTokens" in createArgs || "max_tokens" in createArgs;
        expect(hasMaxTokens).toBe(true);

        // The value should be 1000, not undefined
        expect(createArgs.maxTokens).toBe(1000);
      });
    });
  });
});
