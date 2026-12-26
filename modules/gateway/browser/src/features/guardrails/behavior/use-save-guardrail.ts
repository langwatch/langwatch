import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { useState } from "react";

import { api } from "../../../behavior/gateway-api.ts";
import { useShowErrorToast } from "../../../behavior/gateway-feedback.ts";
import { useOrganizationTeamProject } from "../../../behavior/gateway-session.ts";
import {
  changesOfGuardrail,
  type EditableGuardrail,
  type GuardrailWrite,
} from "../model/guardrail-choices.ts";
import { useAttachGuardrail } from "./use-attach-guardrail.ts";

/** Says why a save failed. One refused over someone else's edit also reads the list again. */
export function useGuardrailSaveFailure({ projectId }: { projectId: string }) {
  const utils = api.useUtils();
  const showErrorToast = useShowErrorToast();

  return async ({ error, fallbackTitle }: { error: unknown; fallbackTitle: string }) => {
    showErrorToast({ error, fallbackTitle });
    if (readHandledError(error)?.code === "gateway_guardrail_changed") {
      await utils.gatewayGuardrails.list.invalidate({ projectId });
    }
  };
}

/** Creates or updates the guardrail; null when it could not, with the reason already shown. */
function useWriteGuardrail({
  projectId,
  guardrail,
}: {
  projectId: string;
  guardrail: EditableGuardrail | null;
}): (input: GuardrailWrite) => Promise<EditableGuardrail | null> {
  const utils = api.useUtils();
  const showFailure = useGuardrailSaveFailure({ projectId });
  const create = api.gatewayGuardrails.create.useMutation();
  const update = api.gatewayGuardrails.update.useMutation();

  return async (input) => {
    try {
      const saved = guardrail
        ? await update.mutateAsync({
            ...changesOfGuardrail({ guardrail, write: input }),
            projectId,
            id: guardrail.id,
            seenUpdatedAt: guardrail.updatedAt,
          })
        : await create.mutateAsync({ ...input, projectId });
      await utils.gatewayGuardrails.list.invalidate({ projectId });
      return saved;
    } catch (error) {
      await showFailure({
        error,
        fallbackTitle: guardrail ? "Couldn't save the guardrail" : "Couldn't create the guardrail",
      });
      return null;
    }
  };
}

/** Saves the guardrail, then turns a new one on for the key the drawer was opened from. */
export function useSaveGuardrail({
  projectId,
  guardrail,
  virtualKeyId,
  onClose,
}: {
  projectId: string;
  /** The guardrail being edited; null for a new one. */
  guardrail: EditableGuardrail | null;
  virtualKeyId: string | undefined;
  onClose: () => void;
}): {
  save: (write: GuardrailWrite) => Promise<void>;
  /** Turns on the one that was created; set only while it is not on for the key. */
  turnOn: (() => Promise<void>) | null;
  isSaving: boolean;
} {
  const showErrorToast = useShowErrorToast();
  const { organization } = useOrganizationTeamProject();
  const { attach } = useAttachGuardrail({
    organizationId: organization?.id ?? "",
    virtualKeyId,
    projectId,
  });
  const write = useWriteGuardrail({ projectId, guardrail });
  const [isSaving, setIsSaving] = useState(false);
  const [unattached, setUnattached] = useState<EditableGuardrail | null>(null);

  const attachAndClose = async (created: EditableGuardrail) => {
    try {
      await attach(created);
    } catch (error) {
      setUnattached(created);
      showErrorToast({ error, fallbackTitle: "Couldn't turn the guardrail on for this key" });
      return;
    }
    onClose();
  };

  const whileSaving = async (work: () => Promise<void>) => {
    setIsSaving(true);
    try {
      await work();
    } finally {
      setIsSaving(false);
    }
  };

  return {
    save: (input) =>
      whileSaving(async () => {
        const saved = await write(input);
        if (!saved) return;
        if (virtualKeyId && !guardrail) await attachAndClose(saved);
        else onClose();
      }),
    turnOn: unattached && (() => whileSaving(() => attachAndClose(unattached))),
    isSaving,
  };
}
