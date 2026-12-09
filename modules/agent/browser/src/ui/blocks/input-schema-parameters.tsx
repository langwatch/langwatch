/**
 * The inputs an agent's code declares, read from its input schema (ADR-226): one row each, an
 * entity's fields one click below. Read only.
 * @see specs/features/agents/connected-agents-ui.feature
 */

import type { InputSchemaDocument } from "@langwatch/agent-contract";
import { ListTable } from "@langwatch/design-system/list-table";
import { Badge, Box, HStack, Text } from "@langwatch/design-system/primitives";
import { Fragment, useState, type ReactNode } from "react";

import { inputSchemaRows, type InputSchemaRow } from "../../model/input-schema-rows.ts";

const COLUMNS = ["Name", "Type", "Options", "Default"] as const;

/** Names, not labels: sentence case reads calmer than the table's all-caps header here. */
const SENTENCE_CASE_HEADERS = {
  "& thead th": { textTransform: "none", letterSpacing: "normal" },
} as const;

const DEFAULT_EMPTY = (
  <Text fontSize="sm" color="fg.muted">
    This agent declares no run parameters.
  </Text>
);

/**
 * The parameters table of an input schema, or `empty` while it declares none. `usedBy`, when
 * given, adds a column naming what uses each top-level input.
 */
export function InputSchemaParameters({
  schema,
  usedBy,
  empty = DEFAULT_EMPTY,
}: {
  schema: InputSchemaDocument | undefined;
  usedBy?: Readonly<Record<string, string>>;
  empty?: ReactNode;
}) {
  const rows = inputSchemaRows(schema);
  const columnCount = COLUMNS.length + 1 + (usedBy ? 1 : 0);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const expandable = rows.some((row) => row.fields.length > 0);
  const toggle = (name: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(name)) next.add(name);
      return next;
    });

  if (rows.length === 0) return empty;

  return (
    <Box css={SENTENCE_CASE_HEADERS}>
      <ListTable density="compact" scroll="x" scrollLabel="Parameters">
        <ListTable.Header>
          <ListTable.Row>
            {expandable && <ListTable.ColumnHeader label="Fields" width="40px" />}
            {COLUMNS.map((column) => (
              <ListTable.ColumnHeader key={column}>{column}</ListTable.ColumnHeader>
            ))}
            {usedBy && <ListTable.ColumnHeader>Used by</ListTable.ColumnHeader>}
          </ListTable.Row>
        </ListTable.Header>
        <ListTable.Body>
          {rows.map((row) => {
            const isOpen = open.has(row.name);
            const panelId = `input-schema-fields-${row.name}`;
            return (
              <Fragment key={row.name}>
                <ListTable.Row expanded={isOpen}>
                  {expandable &&
                    (row.fields.length > 0 ? (
                      <ListTable.ExpandCell
                        expanded={isOpen}
                        onToggle={() => toggle(row.name)}
                        label={`Fields of ${row.name}`}
                        panelId={panelId}
                      />
                    ) : (
                      <ListTable.Cell />
                    ))}
                  <RowCells row={row} />
                  {usedBy && (
                    <ListTable.Cell tone={usedBy[row.name] ? "default" : "muted"}>
                      {usedBy[row.name] ?? "none"}
                    </ListTable.Cell>
                  )}
                </ListTable.Row>
                {isOpen && (
                  <ListTable.SpanRow columns={columnCount} id={panelId}>
                    <FieldsTable name={row.name} fields={row.fields} />
                  </ListTable.SpanRow>
                )}
              </Fragment>
            );
          })}
        </ListTable.Body>
      </ListTable>
    </Box>
  );
}

/** An entity's fields, indented under the input they belong to. */
function FieldsTable({ name, fields }: { name: string; fields: readonly InputSchemaRow[] }) {
  return (
    <Box paddingLeft={10} paddingRight={3} paddingY={2} data-testid={`input-schema-fields-${name}`}>
      <ListTable density="compact" scroll="x" scrollLabel={`Fields of ${name}`}>
        <ListTable.Header>
          <ListTable.Row>
            {COLUMNS.map((column) => (
              <ListTable.ColumnHeader key={column}>{column}</ListTable.ColumnHeader>
            ))}
          </ListTable.Row>
        </ListTable.Header>
        <ListTable.Body>
          {fields.map((field) => (
            <ListTable.Row key={field.name}>
              <RowCells row={field} />
            </ListTable.Row>
          ))}
        </ListTable.Body>
      </ListTable>
    </Box>
  );
}

function RowCells({ row }: { row: InputSchemaRow }) {
  return (
    <>
      <ListTable.Cell mono>
        <HStack as="span" gap={2}>
          <span>{row.name}</span>
          {row.required && (
            <Badge size="xs" variant="subtle">
              required
            </Badge>
          )}
        </HStack>
      </ListTable.Cell>
      <ListTable.Cell>{row.type}</ListTable.Cell>
      <ListTable.Cell tone={row.options.length > 0 ? "default" : "muted"}>
        {optionsText(row)}
      </ListTable.Cell>
      <ListTable.Cell
        mono={row.defaultText !== null}
        tone={row.defaultText === null ? "muted" : "default"}
      >
        {row.defaultText ?? "none"}
      </ListTable.Cell>
    </>
  );
}

/** An entity takes no options; a scalar without any takes any value. */
function optionsText(row: InputSchemaRow): string {
  if (row.options.length > 0) return row.options.join(", ");
  return row.type === "object" || row.type.startsWith("list") ? "" : "any value";
}
