/** The organization's private endpoints, one row each, with the hostnames bound to them. */
import { ListTable } from "@langwatch/design-system/list-table";
import { Badge, Button, Code, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import type {
  OrganizationPrivateModelEndpoint,
  PrivateModelEndpointBinding,
} from "@langwatch/model-provider-contract";
import { Plus } from "lucide-react";

import { PRIVATE_ENDPOINT_STATUS_LABELS } from "../../model/private-endpoint-bindings.ts";

type RowActions = {
  onAdd: (endpoint: OrganizationPrivateModelEndpoint) => void;
  onChange: (binding: PrivateModelEndpointBinding) => void;
  onRemove: (binding: PrivateModelEndpointBinding) => void;
};

export function PrivateEndpointsTable({
  rows,
  ...actions
}: { rows: readonly OrganizationPrivateModelEndpoint[] } & RowActions) {
  return (
    <ListTable scroll="x" scrollLabel="Private endpoints">
      <ListTable.Header>
        <ListTable.Row>
          <ListTable.ColumnHeader>Name</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Region</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Status</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Hostnames</ListTable.ColumnHeader>
          <ListTable.ActionHeader />
        </ListTable.Row>
      </ListTable.Header>
      <ListTable.Body>
        {rows.map((endpoint) => (
          <EndpointRow key={endpoint.id} endpoint={endpoint} {...actions} />
        ))}
      </ListTable.Body>
    </ListTable>
  );
}

function EndpointRow({
  endpoint,
  onAdd,
  onChange,
  onRemove,
}: { endpoint: OrganizationPrivateModelEndpoint } & RowActions) {
  return (
    <ListTable.Row>
      <ListTable.Cell>{endpoint.name}</ListTable.Cell>
      <ListTable.Cell>{endpoint.region}</ListTable.Cell>
      <ListTable.Cell>
        <Badge colorPalette={endpoint.status === "in_use" ? "green" : "gray"}>
          {PRIVATE_ENDPOINT_STATUS_LABELS[endpoint.status]}
        </Badge>
      </ListTable.Cell>
      <ListTable.Cell>
        {endpoint.bindings.length === 0 ? (
          <Text textStyle="sm" color="fg.muted">
            No hostnames
          </Text>
        ) : (
          <VStack align="start" gap={1}>
            {endpoint.bindings.map((binding) => (
              <HStack key={binding.id} gap={2}>
                <Code>{binding.hostname}</Code>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={`Change ${binding.hostname}`}
                  onClick={() => onChange(binding)}
                >
                  Change
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={`Remove ${binding.hostname}`}
                  onClick={() => onRemove(binding)}
                >
                  Remove
                </Button>
              </HStack>
            ))}
          </VStack>
        )}
      </ListTable.Cell>
      <ListTable.ActionCell>
        <Button
          size="xs"
          variant="outline"
          aria-label={`Add a hostname to ${endpoint.name}`}
          onClick={() => onAdd(endpoint)}
        >
          <Plus size={14} />
          Add hostname
        </Button>
      </ListTable.ActionCell>
    </ListTable.Row>
  );
}
