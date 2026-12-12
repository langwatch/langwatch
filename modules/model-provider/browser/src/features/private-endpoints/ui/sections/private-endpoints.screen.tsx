/**
 * `/settings/private-endpoints` (ADR-203): the organization's private endpoints, never their
 * addresses, and the hostnames bound to them.
 * Spec: specs/security/org-private-model-endpoints.feature.
 */
import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { ListPage, type ListPageErrorConfig } from "@langwatch/design-system/list-page";
import { Network } from "lucide-react";
import type { ReactNode } from "react";

import { useBindingEditor } from "../../behavior/use-binding-editor.ts";
import { EMPTY_BINDING_DRAFT } from "../../model/private-endpoint-bindings.ts";
import { BindingDialog } from "../blocks/binding-dialog.tsx";
import { PrivateEndpointsTable } from "../blocks/private-endpoints-table.tsx";

const PRIVATE_ENDPOINTS_DOCS_NEXT = {
  kind: "docs",
  label: "How private endpoints work",
  href: "https://langwatch.ai/docs/platform/private-endpoints",
} as const;

export default function PrivateEndpointsScreen() {
  const editor = useBindingEditor();
  const { endpoints, editing, removing } = editor;
  const rows = endpoints.data ?? [];

  return (
    <>
      <EndpointsListPage endpoints={endpoints}>
        <PrivateEndpointsTable
          rows={rows}
          onAdd={(endpoint) =>
            editor.open({ kind: "add", initial: { endpointId: endpoint.id, hostname: "" } })
          }
          onChange={(binding) =>
            editor.open({
              kind: "change",
              bindingId: binding.id,
              initial: { endpointId: binding.endpointId, hostname: binding.hostname },
            })
          }
          onRemove={editor.askRemove}
        />
      </EndpointsListPage>

      <BindingDialog
        open={!!editing}
        title={editing?.kind === "change" ? "Change hostname" : "Add hostname"}
        submitLabel={editing?.kind === "change" ? "Save" : "Add"}
        endpoints={rows}
        initial={editing?.initial ?? EMPTY_BINDING_DRAFT}
        errors={editor.errors}
        loading={editor.saving}
        onSubmit={editor.save}
        onEdit={editor.clearErrors}
        onClose={editor.close}
      />

      <ConfirmDialog
        open={!!removing}
        title="Remove hostname?"
        description={`Model calls to ${removing?.hostname ?? "this hostname"} stop reaching your private endpoint.`}
        confirmLabel="Remove"
        loading={editor.removingPending}
        onConfirm={editor.remove}
        onClose={editor.cancelRemove}
      />
    </>
  );
}

/** The page around the table: loading, empty, or a failed read that keeps rows already held. */
function EndpointsListPage({
  endpoints,
  children,
}: {
  endpoints: ReturnType<typeof useBindingEditor>["endpoints"];
  children: ReactNode;
}) {
  const shared = {
    title: "Private endpoints",
    description:
      "Point your own hostnames at the private endpoints LangWatch set up for your organization.",
  };
  const readError: ListPageErrorConfig = {
    title: "Couldn't load your private endpoints",
    onRetry: () => void endpoints.refetch(),
    next: [PRIVATE_ENDPOINTS_DOCS_NEXT],
  };

  if (endpoints.isError && !endpoints.data) {
    return (
      <ListPage {...shared} state="error" error={readError}>
        {children}
      </ListPage>
    );
  }
  if (!endpoints.isLoading && (endpoints.data ?? []).length === 0) {
    return (
      <ListPage
        {...shared}
        state="empty"
        empty={{
          title: "No private endpoints yet",
          description:
            "LangWatch staff set up private endpoints on request, for a model gateway inside your own network. Contact us to set one up.",
          icon: <Network size={24} />,
          next: [PRIVATE_ENDPOINTS_DOCS_NEXT],
        }}
      >
        {children}
      </ListPage>
    );
  }
  return (
    <ListPage
      {...shared}
      state={endpoints.isLoading ? "loading" : "ready"}
      {...(endpoints.isError ? { error: readError } : {})}
    >
      {children}
    </ListPage>
  );
}
