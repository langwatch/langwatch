/**
 * The staff side of an organization's private endpoints (ADR-203): the list, the open form and
 * the endpoint awaiting removal, and the mutations behind them.
 */
import type { StaffPrivateModelEndpoint } from "@langwatch/model-provider-contract";
import { useState } from "react";

import { api } from "../../../behavior/ops-api.ts";
import { useOpsToaster, useShowErrorToast } from "../../../behavior/ops-feedback.ts";
import {
  EMPTY_PRIVATE_ENDPOINT_FORM,
  privateEndpointFormOf,
  privateEndpointValues,
  serverRefusedPrivateEndpointFields,
  type PrivateEndpointField,
  type PrivateEndpointFieldErrors,
  type PrivateEndpointForm,
} from "../model/private-endpoint-form.ts";

/** The form that is open: a new endpoint, or one being changed. */
type Editing = { endpointId: string | null; form: PrivateEndpointForm };

/** The cached list, written from what each mutation answered rather than refetched. */
type ListCache = {
  put: (endpoint: StaffPrivateModelEndpoint) => void;
  drop: (endpointId: string) => void;
};

export function usePrivateEndpointsEditor({ organizationId }: { organizationId: string }) {
  const utils = api.useUtils();
  const endpoints = api.privateModelEndpoint.listForStaff.useQuery({ organizationId });
  const cache: ListCache = {
    put: (endpoint) => {
      const list = utils.privateModelEndpoint.listForStaff;
      // With no full list held, one row would hide the rest: read the whole list instead.
      if (!list.getData({ organizationId })) return void list.invalidate({ organizationId });
      list.setData({ organizationId }, (prev) =>
        prev?.some((row) => row.id === endpoint.id)
          ? prev.map((row) => (row.id === endpoint.id ? endpoint : row))
          : [...(prev ?? []), endpoint],
      );
    },
    drop: (endpointId) =>
      utils.privateModelEndpoint.listForStaff.setData({ organizationId }, (prev) =>
        prev?.filter((row) => row.id !== endpointId),
      ),
  };
  const form = useEndpointForm({ organizationId, cache });
  const removal = useEndpointRemoval({ organizationId, cache });
  return { endpoints, ...form, ...removal };
}

/** The open register or edit form, its field errors, and the save behind it. */
function useEndpointForm({ organizationId, cache }: { organizationId: string; cache: ListCache }) {
  const toaster = useOpsToaster();
  const showErrorToast = useShowErrorToast();
  const register = api.privateModelEndpoint.register.useMutation({ onSuccess: cache.put });
  const update = api.privateModelEndpoint.update.useMutation({ onSuccess: cache.put });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [errors, setErrors] = useState<PrivateEndpointFieldErrors>({});

  const open = (next: Editing) => {
    setErrors({});
    setEditing(next);
  };

  const setField = (field: PrivateEndpointField, value: string) => {
    setEditing((prev) => prev && { ...prev, form: { ...prev.form, [field]: value } });
    setErrors((prev) => ({ ...prev, [field]: undefined }));
  };

  const callbacks = (title: string, fallbackTitle: string) => ({
    onSuccess: () => {
      toaster.create({ title, type: "success", duration: 3000 });
      setEditing(null);
    },
    onError: (error: unknown) => {
      const refused = serverRefusedPrivateEndpointFields(error);
      if (Object.keys(refused).length > 0) return setErrors(refused);
      showErrorToast({ error, fallbackTitle });
    },
  });

  const save = () => {
    if (!editing) return;
    const parsed = privateEndpointValues(editing.form);
    if (!parsed.ok) return setErrors(parsed.errors);
    if (editing.endpointId === null) {
      register.mutate(
        { organizationId, ...parsed.values },
        callbacks("Private endpoint registered", "Couldn't register the private endpoint"),
      );
      return;
    }
    update.mutate(
      { organizationId, endpointId: editing.endpointId, ...parsed.values },
      callbacks("Private endpoint updated", "Couldn't update the private endpoint"),
    );
  };

  return {
    editing,
    errors,
    saving: register.isPending || update.isPending,
    openNew: () => open({ endpointId: null, form: EMPTY_PRIVATE_ENDPOINT_FORM }),
    openEdit: (endpoint: StaffPrivateModelEndpoint) =>
      open({ endpointId: endpoint.id, form: privateEndpointFormOf(endpoint) }),
    close: () => setEditing(null),
    setField,
    save,
  };
}

/** The endpoint awaiting removal and the removal behind it. */
function useEndpointRemoval({
  organizationId,
  cache,
}: {
  organizationId: string;
  cache: ListCache;
}) {
  const toaster = useOpsToaster();
  const showErrorToast = useShowErrorToast();
  const remove = api.privateModelEndpoint.remove.useMutation({
    onSuccess: (_answer, input) => cache.drop(input.endpointId),
  });
  const [removing, setRemoving] = useState<StaffPrivateModelEndpoint | null>(null);

  const confirmRemove = () => {
    if (!removing) return;
    remove.mutate(
      { organizationId, endpointId: removing.id },
      {
        onSuccess: () => {
          toaster.create({ title: "Private endpoint removed", type: "success", duration: 3000 });
          setRemoving(null);
        },
        onError: (error) =>
          showErrorToast({ error, fallbackTitle: "Couldn't remove the private endpoint" }),
      },
    );
  };

  return {
    removing,
    removingPending: remove.isPending,
    askRemove: setRemoving,
    cancelRemove: () => setRemoving(null),
    confirmRemove,
  };
}
