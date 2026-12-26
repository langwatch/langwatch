import type { GatewayGuardrailDirection } from "@langwatch/gateway-contract";

import { api } from "../../../behavior/gateway-api.ts";
import { withGuardrailAttached } from "../model/guardrail-choices.ts";
import { useChangeGuardrailAttachments } from "./use-change-guardrail-attachments.ts";

/** Turns a guardrail on for one virtual key, beside the ones the key already runs. */
export function useAttachGuardrail({
  organizationId,
  virtualKeyId,
  projectId,
}: {
  organizationId: string;
  virtualKeyId: string | undefined;
  projectId: string;
}): {
  attach: (guardrail: { id: string; direction: GatewayGuardrailDirection }) => Promise<void>;
} {
  const utils = api.useUtils();
  const changeAttachments = useChangeGuardrailAttachments({
    organizationId,
    virtualKeyId: virtualKeyId ?? "",
    projectId,
  });

  return {
    attach: async ({ id, direction }) => {
      if (!virtualKeyId) return;
      await changeAttachments({
        change: (attachments) => withGuardrailAttached({ attachments, guardrailId: id, direction }),
      });
      await utils.virtualKeys.get.invalidate({ organizationId, id: virtualKeyId });
    },
  };
}
