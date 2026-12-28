/**
 * The organization's side of its private endpoints (ADR-203): the list, the open hostname dialog,
 * the binding awaiting removal, and the binding changes behind them.
 */
import type { PrivateModelEndpointBinding } from "@langwatch/model-provider-contract";
import { useState } from "react";

import { useModelProviderHost } from "../../../model/model-provider-host.ts";
import {
  bindingFieldErrors,
  type BindingDraft,
  type BindingFieldErrors,
} from "../model/private-endpoint-bindings.ts";
import { usePrivateEndpointBindings } from "./use-private-endpoint-bindings.ts";

/** The dialog that is open: adding to an endpoint, or changing one binding. */
export type BindingEditing =
  | { kind: "add"; initial: BindingDraft }
  | { kind: "change"; bindingId: string; initial: BindingDraft };

export function useBindingEditor() {
  const host = useModelProviderHost();
  const organizationId = host.scope().organizationId ?? "";
  const { endpoints, bind, rebind, unbind } = usePrivateEndpointBindings({ organizationId });
  const [editing, setEditing] = useState<BindingEditing | null>(null);
  const [errors, setErrors] = useState<BindingFieldErrors>({});
  const [removing, setRemoving] = useState<PrivateModelEndpointBinding | null>(null);

  const open = (next: BindingEditing) => {
    setErrors({});
    setEditing(next);
  };

  const onRefused = (fallbackTitle: string) => (error: unknown) => {
    const refused = bindingFieldErrors(error);
    if (refused.hostname) return setErrors(refused);
    host.failed({ error, fallbackTitle });
  };

  const save = (draft: BindingDraft) => {
    if (!editing) return;
    setErrors({});
    const done = () => {
      host.succeeded({ title: "Hostname saved" });
      setEditing(null);
    };
    const { endpointId, hostname } = draft;
    if (editing.kind === "add") {
      bind.mutate(
        { organizationId, endpointId, hostname },
        { onSuccess: done, onError: onRefused("Couldn't add the hostname") },
      );
      return;
    }
    rebind.mutate(
      { organizationId, bindingId: editing.bindingId, endpointId, hostname },
      { onSuccess: done, onError: onRefused("Couldn't change the hostname") },
    );
  };

  const remove = () => {
    if (!removing) return;
    unbind.mutate(
      { organizationId, bindingId: removing.id },
      {
        onSuccess: () => {
          host.succeeded({ title: "Hostname removed" });
          setRemoving(null);
        },
        onError: (error) => host.failed({ error, fallbackTitle: "Couldn't remove the hostname" }),
      },
    );
  };

  return {
    endpoints,
    editing,
    errors,
    removing,
    saving: bind.isPending || rebind.isPending,
    removingPending: unbind.isPending,
    open,
    save,
    clearErrors: () => setErrors({}),
    close: () => setEditing(null),
    askRemove: setRemoving,
    cancelRemove: () => setRemoving(null),
    remove,
  };
}
