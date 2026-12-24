import {
  type GatewayGuardrailDirection,
  virtualKeyConfigSchema,
} from "@langwatch/gateway-contract";

import { api } from "../../../behavior/gateway-api.ts";
import { withGuardrailAttached } from "../model/guardrail-choices.ts";

/** Turns a guardrail on for one virtual key, beside the ones the key already runs. */
export function useAttachGuardrail({
  organizationId,
  virtualKeyId,
}: {
  organizationId: string;
  virtualKeyId: string | undefined;
}): {
  attach: (guardrail: { id: string; direction: GatewayGuardrailDirection }) => Promise<void>;
} {
  const utils = api.useUtils();
  const update = api.virtualKeys.update.useMutation();
  const keyQuery = api.virtualKeys.get.useQuery(
    { organizationId, id: virtualKeyId ?? "" },
    { enabled: !!organizationId && !!virtualKeyId },
  );

  return {
    attach: async ({ id, direction }) => {
      if (!virtualKeyId) return;
      // Read again: the key may have gained a guardrail since the page loaded.
      const { data, error } = await keyQuery.refetch();
      // A failed read hands back the old key, and writing that would drop what was added since.
      if (error || !data) throw error ?? new Error("The virtual key could not be read");
      const { guardrailAttachments } = virtualKeyConfigSchema
        .pick({ guardrailAttachments: true })
        .parse(data.config ?? {});
      await update.mutateAsync({
        organizationId,
        id: virtualKeyId,
        config: {
          guardrailAttachments: withGuardrailAttached({
            attachments: guardrailAttachments,
            guardrailId: id,
            direction,
          }),
        },
      });
      await utils.virtualKeys.get.invalidate({ organizationId, id: virtualKeyId });
    },
  };
}
