/**
 * The inputs an agent's code declares, read from its input schema (ADR-226): one row each, an
 * entity's fields indented under it. Read only.
 * @see specs/features/agents/connected-agents-ui.feature
 */

import type { InputSchemaDocument } from "@langwatch/agent-contract";
import { Text } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

import { inputSchemaRows } from "../../model/input-schema-rows.ts";
import { InputSchemaFieldRows } from "./input-schema-field-rows.tsx";

const DEFAULT_EMPTY = (
  <Text fontSize="sm" color="fg.muted">
    This agent declares no run parameters.
  </Text>
);

/**
 * The parameter rows of an input schema, or `empty` while it declares none. `definedIn`, when
 * given, names the step that defines each top-level input in that input's info tooltip.
 */
export function InputSchemaParameters({
  schema,
  definedIn,
  empty = DEFAULT_EMPTY,
}: {
  schema: InputSchemaDocument | undefined;
  definedIn?: Readonly<Record<string, string>>;
  empty?: ReactNode;
}) {
  const rows = inputSchemaRows(schema);
  if (rows.length === 0) return empty;
  return <InputSchemaFieldRows rows={rows} {...(definedIn ? { definedIn } : {})} />;
}
