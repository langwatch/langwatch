import type { GuardrailAttachment } from "@langwatch/gateway-contract";
import { useState } from "react";

import { api } from "../../../behavior/gateway-api.ts";
import { useGatewayToaster, useShowErrorToast } from "../../../behavior/gateway-feedback.ts";
import { attachedGuardrailIds, withGuardrailsSwitched } from "../model/guardrail-choices.ts";
import {
  type SeenAttachments,
  useChangeGuardrailAttachments,
} from "./use-change-guardrail-attachments.ts";

/** Turns a project's guardrails on or off for one key and says how it went. */
export function useSwitchGuardrails({
  organizationId,
  virtualKeyId,
  projectId,
  onSaved,
}: {
  organizationId: string;
  virtualKeyId: string;
  projectId: string;
  /** Runs before the save counts as over. */
  onSaved: () => Promise<void>;
}): {
  save: (input: {
    seen: SeenAttachments;
    /** Only the guardrails that were changed, and whether each is now on. */
    switched: ReadonlyMap<string, boolean>;
  }) => Promise<void>;
  isSaving: boolean;
} {
  const toaster = useGatewayToaster();
  const showErrorToast = useShowErrorToast();
  const changeAttachments = useChangeGuardrailAttachments({
    organizationId,
    virtualKeyId,
    projectId,
  });
  const listQuery = api.gatewayGuardrails.list.useQuery({ projectId }, { enabled: !!projectId });
  const [isSaving, setIsSaving] = useState(false);

  /** Reads the list again when the key runs one it lacks: a colleague may have just created it. */
  const guardrailsCovering = async (attachments: readonly GuardrailAttachment[]) => {
    const listed = listQuery.data ?? [];
    const known = new Set(listed.map(({ id }) => id));
    const isCovered = [...attachedGuardrailIds(attachments)].every((id) => known.has(id));
    if (isCovered) return listed;
    const { data, error } = await listQuery.refetch();
    if (error || !data) throw error ?? new Error("The guardrails could not be read");
    return data;
  };

  return {
    save: async ({ seen, switched }) => {
      setIsSaving(true);
      try {
        await changeAttachments({
          seen,
          change: async (attachments) =>
            withGuardrailsSwitched({
              attachments,
              guardrails: await guardrailsCovering(attachments),
              switched,
            }),
        });
        toaster.create({ title: "Guardrails updated", type: "success" });
        await onSaved();
      } catch (error) {
        showErrorToast({ error, fallbackTitle: "Couldn't update the guardrails" });
      } finally {
        setIsSaving(false);
      }
    },
    isSaving,
  };
}
