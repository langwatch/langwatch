/**
 * Staff register, change and remove an organization's private endpoints (ADR-203). Only staff see
 * the addresses; the organization binds its own hostnames in settings.
 */
import { Dialog } from "@langwatch/design-system/dialog";
import {
  Badge,
  Button,
  Field,
  HStack,
  Input,
  Spacer,
  Text,
  Textarea,
  VStack,
} from "@langwatch/design-system/primitives";
import type { StaffPrivateModelEndpoint } from "@langwatch/model-provider-contract";

import { useOpsHost } from "../../../../model/ops-host.ts";
import { ConfirmDialog } from "../../../../ui/elements/ops-confirm-dialog.tsx";
import { usePrivateEndpointsEditor } from "../../behavior/use-private-endpoints-editor.ts";
import {
  type PrivateEndpointField,
  type PrivateEndpointFieldErrors,
  type PrivateEndpointForm,
} from "../../model/private-endpoint-form.ts";
import { SectionHeading } from "../elements/admin-cells.tsx";

const FORM_ID = "ops-private-endpoint-form";

export function PrivateEndpointsSection({ organizationId }: { organizationId: string }) {
  const canManage = useOpsHost().isOpsAdmin();
  const editor = usePrivateEndpointsEditor({ organizationId });
  const { editing } = editor;

  return (
    <VStack align="stretch" gap={2}>
      <HStack>
        <SectionHeading>Private endpoints</SectionHeading>
        <Spacer />
        {canManage && (
          <Button size="xs" variant="outline" onClick={editor.openNew}>
            Register endpoint
          </Button>
        )}
      </HStack>
      <EndpointList
        isLoading={editor.endpoints.isLoading}
        endpoints={editor.endpoints.data}
        canManage={canManage}
        onRetry={() => void editor.endpoints.refetch()}
        onEdit={editor.openEdit}
        onRemove={editor.askRemove}
      />

      <Dialog
        open={!!editing}
        onClose={editor.close}
        title={editing?.endpointId ? "Edit private endpoint" : "Register private endpoint"}
        formId={FORM_ID}
        onSubmit={editor.save}
        busy={editor.saving}
        primaryAction={{
          label: editing?.endpointId ? "Save" : "Register",
          type: "submit",
          loading: editor.saving,
        }}
      >
        {editing && (
          <EndpointFields form={editing.form} errors={editor.errors} setField={editor.setField} />
        )}
      </Dialog>

      <ConfirmDialog
        open={!!editor.removing}
        onClose={editor.cancelRemove}
        onConfirm={editor.confirmRemove}
        title="Remove private endpoint?"
        description={`This removes ${editor.removing?.name ?? "the endpoint"} and every hostname the organization bound to it. Their model calls stop reaching it.`}
        isLoading={editor.removingPending}
      />
    </VStack>
  );
}

function EndpointList({
  isLoading,
  endpoints,
  canManage,
  onRetry,
  onEdit,
  onRemove,
}: {
  isLoading: boolean;
  endpoints: readonly StaffPrivateModelEndpoint[] | undefined;
  canManage: boolean;
  onRetry: () => void;
  onEdit: (endpoint: StaffPrivateModelEndpoint) => void;
  onRemove: (endpoint: StaffPrivateModelEndpoint) => void;
}) {
  if (isLoading) {
    return (
      <Text fontSize="sm" color="fg.muted">
        Loading private endpoints…
      </Text>
    );
  }
  if (!endpoints) {
    return (
      <HStack>
        <Text fontSize="sm" color="fg.error">
          The private endpoints could not be loaded.
        </Text>
        <Button size="xs" variant="outline" onClick={onRetry}>
          Retry
        </Button>
      </HStack>
    );
  }
  if (endpoints.length === 0) {
    return (
      <Text fontSize="sm" color="fg.muted">
        No private endpoints. Register one once its PrivateLink endpoint exists.
      </Text>
    );
  }
  return (
    <VStack align="stretch" gap={3}>
      {endpoints.map((endpoint) => (
        <VStack
          key={endpoint.id}
          align="stretch"
          gap={1}
          borderWidth="1px"
          borderColor="border.muted"
          borderRadius="md"
          padding={3}
          data-testid="ops-private-endpoint"
        >
          <HStack>
            <Text fontSize="sm" fontWeight="medium">
              {endpoint.name}
            </Text>
            <Text fontSize="sm" color="fg.muted">
              {endpoint.region}
            </Text>
            <Badge colorPalette={endpoint.status === "in_use" ? "green" : "gray"}>
              {endpoint.status === "in_use" ? "In use" : "Unbound"}
            </Badge>
            <Spacer />
            {canManage && (
              <>
                <Button size="xs" variant="ghost" onClick={() => onEdit(endpoint)}>
                  Edit
                </Button>
                <Button size="xs" variant="ghost" onClick={() => onRemove(endpoint)}>
                  Remove
                </Button>
              </>
            )}
          </HStack>
          <Text fontSize="xs" fontFamily="mono">
            {endpoint.addresses.join(", ")} on port {endpoint.port}
          </Text>
          <Text fontSize="xs" color="fg.muted">
            {endpoint.bindings.length === 0
              ? "No hostnames bound"
              : `Hostnames: ${endpoint.bindings.map((binding) => binding.hostname).join(", ")}`}
          </Text>
        </VStack>
      ))}
    </VStack>
  );
}

function EndpointFields({
  form,
  errors,
  setField,
}: {
  form: PrivateEndpointForm;
  errors: PrivateEndpointFieldErrors;
  setField: (field: PrivateEndpointField, value: string) => void;
}) {
  return (
    <VStack gap={4} align="stretch">
      <Field.Root invalid={!!errors.name}>
        <Field.Label>Name</Field.Label>
        <Input
          value={form.name}
          onChange={(e) => setField("name", e.target.value)}
          placeholder="Inference"
        />
        {errors.name && <Field.ErrorText>{errors.name}</Field.ErrorText>}
      </Field.Root>
      <Field.Root invalid={!!errors.region}>
        <Field.Label>Region</Field.Label>
        <Input
          value={form.region}
          onChange={(e) => setField("region", e.target.value)}
          placeholder="eu-west-1"
        />
        {errors.region && <Field.ErrorText>{errors.region}</Field.ErrorText>}
      </Field.Root>
      <Field.Root invalid={!!errors.addresses}>
        <Field.Label>Addresses</Field.Label>
        <Textarea
          rows={3}
          value={form.addresses}
          onChange={(e) => setField("addresses", e.target.value)}
          placeholder={"10.20.1.21\n10.20.2.34"}
          fontFamily="mono"
          fontSize="xs"
        />
        {errors.addresses && <Field.ErrorText>{errors.addresses}</Field.ErrorText>}
        <Field.HelperText>
          The private addresses of the endpoint's network interfaces. Separate them with commas or
          new lines.
        </Field.HelperText>
      </Field.Root>
      <Field.Root invalid={!!errors.port}>
        <Field.Label>Port</Field.Label>
        <Input
          type="number"
          min={1}
          max={65535}
          step={1}
          value={form.port}
          onChange={(e) => setField("port", e.target.value)}
        />
        {errors.port && <Field.ErrorText>{errors.port}</Field.ErrorText>}
      </Field.Root>
    </VStack>
  );
}
