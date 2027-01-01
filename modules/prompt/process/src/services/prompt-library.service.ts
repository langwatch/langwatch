import { isUpgradeInProgress } from "@langwatch/api";
import { HandledError } from "@langwatch/handled-error";
import { createLogger } from "@langwatch/observability";
import {
  PromptAddressInvalidError,
  PromptNotFoundError,
  PromptTagUnprocessableError,
  apiResponsePromptWithVersionDataSchema,
  parsePromptShorthand,
  type ApiResponsePrompt,
  type CreatePromptCommand,
  type PromptRestSyncInput,
  type PromptSyncResult,
  type PromptTagAssignment,
  type UpdatePromptCommand,
  type VersionedPrompt,
} from "@langwatch/prompt-contract";

import type { BeforePromptSync } from "./prompt-sync.service.ts";
import type { PromptService } from "./prompt.service.ts";

const restLogger = createLogger("langwatch:api:prompts");

/** A write ahead of the schema mid-upgrade answers `upgrade_in_progress`: expected, so warn. */
function unhandledLevel(error: unknown): "warn" | "error" {
  return isUpgradeInProgress(error) ? "warn" : "error";
}

/** The ids a saved version is recorded with. */
export type PromptVersionSavedInput = {
  projectId: string;
  promptId: string;
  versionId: string;
  authorId?: string | null;
};

/**
 * A prompt as the `/api/prompts` REST family reads and writes it, tags included:
 * its refusals keep the statuses that family has always answered with.
 */
export class PromptLibraryService {
  static create(options: {
    prompts: PromptService;
    afterPromptCreated: (input: { projectId: string; promptId: string }) => void;
    afterPromptVersionSaved: (input: PromptVersionSavedInput) => void;
  }): PromptLibraryService {
    return new PromptLibraryService(options);
  }

  readonly #prompts: PromptService;
  readonly #afterPromptCreated: (input: { projectId: string; promptId: string }) => void;
  readonly #afterPromptVersionSaved: (input: PromptVersionSavedInput) => void;

  private constructor(options: {
    prompts: PromptService;
    afterPromptCreated: (input: { projectId: string; promptId: string }) => void;
    afterPromptVersionSaved: (input: PromptVersionSavedInput) => void;
  }) {
    this.#prompts = options.prompts;
    this.#afterPromptCreated = options.afterPromptCreated;
    this.#afterPromptVersionSaved = options.afterPromptVersionSaved;
  }

  async getByAddress(input: {
    address: string;
    version?: number;
    tag?: string;
    projectId: string;
    organizationId: string;
  }): Promise<VersionedPrompt> {
    try {
      const shorthand = parsePromptShorthand(input.address);

      // hadSuffix is true even for "latest" (which normalizes away), so
      // "foo:latest?tag=production" is correctly rejected.
      if (shorthand.hadSuffix && (input.tag || input.version)) {
        throw new PromptAddressInvalidError(
          `Conflict: shorthand syntax in path cannot be combined with tag or version query parameters. Use one or the other, not both.`,
        );
      }

      const version = shorthand.version ?? input.version;
      const tag = shorthand.tag ?? input.tag;

      restLogger.info(
        { projectId: input.projectId, id: shorthand.slug, version, tag },
        "Getting prompt",
      );

      return await this.#getByIdOrHandle({
        idOrHandle: shorthand.slug,
        projectId: input.projectId,
        organizationId: input.organizationId,
        ...(version === undefined ? {} : { version }),
        ...(tag === undefined ? {} : { tag }),
      });
    } catch (error: unknown) {
      throw PromptTagUnprocessableError.fromRestRefusal(error);
    }
  }

  async createWithTags(
    input: CreatePromptCommand & { organizationId: string; tags?: string[] },
  ): Promise<ApiResponsePrompt> {
    const { tags, ...data } = input;

    restLogger.info(
      {
        handle: data.handle,
        scope: data.scope,
        projectId: data.projectId,
        organizationId: data.organizationId,
        tags,
      },
      "Creating new prompt with initial version",
    );

    try {
      const created = await this.#prompts.createPrompt(data);

      restLogger.info({ promptId: created.id }, "Successfully created prompt with initial version");

      const answered = await this.#assignInitialTags({
        prompt: created,
        tags,
        projectId: data.projectId,
        organizationId: data.organizationId,
      });

      this.#afterPromptCreated({ projectId: data.projectId, promptId: created.id });

      return answered;
    } catch (error: unknown) {
      const refusal = PromptTagUnprocessableError.fromRestRefusal(error);
      if (!(refusal instanceof HandledError))
        restLogger[unhandledLevel(error)](
          { projectId: data.projectId, error },
          "Error creating prompt",
        );
      throw refusal;
    }
  }

  async updateWithTags(
    input: UpdatePromptCommand & { organizationId: string; tags?: string[] },
  ): Promise<ApiResponsePrompt> {
    const { tags, organizationId, ...command } = input;
    const { idOrHandle: id, projectId } = command;

    restLogger.info({ projectId, handleOrId: id, data: command.data, tags }, "Updating prompt");

    try {
      const updated = await this.#prompts.updatePrompt(command);

      if (!updated) throw new PromptNotFoundError(`Prompt not found: ${id}`);
      this.#afterPromptVersionSaved({
        projectId,
        promptId: updated.id,
        versionId: updated.versionId,
        authorId: updated.authorId,
      });

      const answered = await this.#assignInitialTags({
        prompt: updated,
        tags,
        projectId,
        organizationId,
      });

      restLogger.info(
        { projectId, promptId: id, handle: updated.handle, scope: updated.scope },
        "Successfully updated prompt",
      );

      return answered;
    } catch (error: unknown) {
      const refusal = PromptTagUnprocessableError.fromRestRefusal(error);
      if (!(refusal instanceof HandledError))
        restLogger[unhandledLevel(error)](
          { projectId, promptId: id, error },
          "Error updating prompt",
        );
      throw refusal;
    }
  }

  async syncAndAnnounce(
    input: PromptRestSyncInput & { beforeSave?: BeforePromptSync },
  ): Promise<PromptSyncResult> {
    const { projectId, idOrHandle: id } = input;

    restLogger.info({ projectId, promptId: id }, "Syncing prompt with local content");

    try {
      const syncResult = await this.#prompts.syncPrompt(input);

      restLogger.info(
        { projectId, promptId: id, action: syncResult.action },
        "Successfully synced prompt",
      );

      if (syncResult.action === "created" && syncResult.prompt) {
        this.#afterPromptCreated({ projectId, promptId: syncResult.prompt.id });
      } else if (syncResult.action === "updated" && syncResult.prompt) {
        this.#afterPromptVersionSaved({
          projectId,
          promptId: syncResult.prompt.id,
          versionId: syncResult.prompt.versionId,
          authorId: syncResult.prompt.authorId,
        });
      }

      return syncResult;
    } catch (error: unknown) {
      const refusal = PromptTagUnprocessableError.fromRestRefusal(error);
      if (!(refusal instanceof HandledError))
        restLogger[unhandledLevel(error)](
          { projectId, promptId: id, error },
          "Error syncing prompt",
        );
      throw refusal;
    }
  }

  /**
   * The tag names a create or an update carried, applied to the version it just
   * wrote, then re-read so the answer carries the tags it now holds.
   */
  async #assignInitialTags(options: {
    prompt: ApiResponsePrompt;
    tags: string[] | undefined;
    projectId: string;
    organizationId: string;
  }): Promise<ApiResponsePrompt> {
    const { prompt, tags, projectId, organizationId } = options;

    if (!tags || tags.length === 0) return prompt;

    await Promise.all(
      tags.map((tag) =>
        this.#assignTag({
          configId: prompt.id,
          versionId: prompt.versionId,
          tag,
          projectId: prompt.projectId,
          organizationId,
        }),
      ),
    );

    restLogger.info({ promptId: prompt.id, tags }, "Assigned tags to version");

    try {
      const refetched = await this.#prompts.getPromptByIdOrHandle({
        idOrHandle: prompt.id,
        projectId,
        organizationId,
      });

      return apiResponsePromptWithVersionDataSchema.parse(refetched);
    } catch (error) {
      if (error instanceof PromptNotFoundError) return prompt;
      throw PromptTagUnprocessableError.fromTagError(error);
    }
  }

  async #getByIdOrHandle(
    input: Parameters<PromptService["getPromptByIdOrHandle"]>[0],
  ): Promise<VersionedPrompt> {
    try {
      return await this.#prompts.getPromptByIdOrHandle(input);
    } catch (error) {
      throw PromptTagUnprocessableError.fromTagError(error);
    }
  }

  async #assignTag(input: Parameters<PromptService["assignTag"]>[0]): Promise<PromptTagAssignment> {
    try {
      return await this.#prompts.assignTag(input);
    } catch (error) {
      throw PromptTagUnprocessableError.fromTagError(error);
    }
  }
}
