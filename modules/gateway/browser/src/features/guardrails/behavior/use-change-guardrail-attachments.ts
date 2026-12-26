import { type GuardrailAttachment, virtualKeyConfigSchema } from "@langwatch/gateway-contract";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";

import { api } from "../../../behavior/gateway-api.ts";
import { guardrailProjectIdOf } from "../model/guardrail-choices.ts";

/** A key's attached guardrails, and the revision of the key they were read at. */
export type SeenAttachments = {
  attachments: readonly GuardrailAttachment[];
  revision: string;
};

/**
 * Changes which guardrails one virtual key runs. Someone may save the key at the same moment, so
 * a refused save reads the key again and applies the change to that, once. A key that moved to
 * another project is left alone: the change was chosen from this project's guardrails.
 */
export function useChangeGuardrailAttachments({
  organizationId,
  virtualKeyId,
  projectId,
}: {
  organizationId: string;
  virtualKeyId: string;
  projectId: string;
}): (input: {
  /** What the change starts from; the key is read first when absent. */
  seen?: SeenAttachments;
  change: (
    attachments: readonly GuardrailAttachment[],
  ) => GuardrailAttachment[] | Promise<GuardrailAttachment[]>;
}) => Promise<void> {
  const update = api.virtualKeys.update.useMutation();
  const keyQuery = api.virtualKeys.get.useQuery(
    { organizationId, id: virtualKeyId },
    { enabled: false },
  );

  const readKey = async (): Promise<SeenAttachments & { isInProject: boolean }> => {
    const { data, error } = await keyQuery.refetch();
    // A failed read hands back the old key, and writing that would drop what was added since.
    if (error || !data) throw error ?? new Error("The virtual key could not be read");
    const { guardrailAttachments } = virtualKeyConfigSchema
      .pick({ guardrailAttachments: true })
      .parse(data.config ?? {});
    return {
      attachments: guardrailAttachments,
      revision: data.revision,
      isInProject: guardrailProjectIdOf(data.scopes) === projectId,
    };
  };

  return async ({ seen, change }) => {
    const saveOver = async ({ attachments, revision }: SeenAttachments) =>
      update.mutateAsync({
        organizationId,
        id: virtualKeyId,
        seenRevision: revision,
        config: { guardrailAttachments: await change(attachments) },
      });

    const first = seen ?? (await readKey());
    try {
      await saveOver(first);
    } catch (error) {
      if (readHandledError(error)?.code !== "virtual_key_changed") throw error;
      const now = await readKey();
      if (!now.isInProject) throw error;
      await saveOver(now);
    }
  };
}
