/**
 * A connector's run parameters and fixture types as the one list of parameters its editor shows.
 * Rows split back into the two stored lists, so storage and the save rules stay as they are; a
 * list no edit changed keeps its untouched state, so it saves back as stored.
 * @see modules/agent/specs/scenario-connector-agent.feature
 */

import {
  BLANK_RUN_PARAMETER_ROW,
  editedRunParameterRows,
  rowWithType,
  type RunParameterRow,
  type RunParameterType,
} from "../../../model/run-parameter-rows.ts";
import type { ConnectorForm, ConnectorFormErrors } from "./connector-form.ts";
import {
  BLANK_FIXTURE_TYPE_ROW,
  editedFixtureTypeRows,
  type FixtureTypeRow,
} from "./fixture-type-rows.ts";

/** A scalar run parameter, or an entity a fixture type describes. */
export type ConnectorParameterRow = { scalar: RunParameterRow } | { entity: FixtureTypeRow };

export type ConnectorParameterKind = "text" | "number" | "true-false" | "object" | "list";

export const CONNECTOR_PARAMETER_KINDS: readonly {
  value: ConnectorParameterKind;
  label: string;
}[] = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "true-false", label: "True or false" },
  { value: "object", label: "Object" },
  { value: "list", label: "List of objects" },
];

const KIND_BY_TYPE: Record<RunParameterType, ConnectorParameterKind> = {
  string: "text",
  number: "number",
  boolean: "true-false",
};

const TYPE_BY_KIND: Partial<Record<ConnectorParameterKind, RunParameterType>> = {
  text: "string",
  number: "number",
  "true-false": "boolean",
};

export const BLANK_CONNECTOR_PARAMETER_ROW: ConnectorParameterRow = {
  scalar: BLANK_RUN_PARAMETER_ROW,
};

/** The rows of a form: entities first, then scalars, the order the input schema reads them in. */
export function connectorParameterRowsOf({
  runParameters,
  fixtureTypes,
}: Pick<ConnectorForm, "runParameters" | "fixtureTypes">): ConnectorParameterRow[] {
  return [
    ...fixtureTypes.rows.map((entity) => ({ entity })),
    ...runParameters.rows.map((scalar) => ({ scalar })),
  ];
}

/** The form change an edit of the rows makes; a list it leaves as it was is not touched. */
export function formWithConnectorParameters({
  form,
  rows,
}: {
  form: Pick<ConnectorForm, "runParameters" | "fixtureTypes">;
  rows: readonly ConnectorParameterRow[];
}): Pick<ConnectorForm, "runParameters" | "fixtureTypes"> {
  const scalars = rows.flatMap((row) => ("scalar" in row ? [row.scalar] : []));
  const entities = rows.flatMap((row) => ("entity" in row ? [row.entity] : []));
  return {
    runParameters: sameRows(form.runParameters.rows, scalars)
      ? form.runParameters
      : editedRunParameterRows({ rows: scalars }),
    fixtureTypes: sameRows(form.fixtureTypes.rows, entities)
      ? form.fixtureTypes
      : editedFixtureTypeRows({ rows: entities }),
  };
}

export function kindOf(row: ConnectorParameterRow): ConnectorParameterKind {
  if ("entity" in row) return row.entity.list ? "list" : "object";
  return KIND_BY_TYPE[row.scalar.type];
}

export function nameOf(row: ConnectorParameterRow): string {
  return "entity" in row ? row.entity.name : row.scalar.name;
}

/** A row switched to another kind: its name and description carry over, the rest starts blank. */
export function rowWithKind({
  row,
  kind,
}: {
  row: ConnectorParameterRow;
  kind: ConnectorParameterKind;
}): ConnectorParameterRow {
  const type = TYPE_BY_KIND[kind];
  if ("scalar" in row && type) return { scalar: rowWithType({ row: row.scalar, type }) };
  if ("entity" in row && !type) return { entity: { ...row.entity, list: kind === "list" } };
  const { name, description } = "entity" in row ? row.entity : row.scalar;
  if (type) {
    return {
      scalar: rowWithType({ row: { ...BLANK_RUN_PARAMETER_ROW, name, description }, type }),
    };
  }
  return { entity: { ...BLANK_FIXTURE_TYPE_ROW, name, description, list: kind === "list" } };
}

/** Each row's problem, and the lists' own, from the two lists' save errors. */
export function connectorParameterErrorsOf({
  rows,
  errors,
}: {
  rows: readonly ConnectorParameterRow[];
  errors: Pick<ConnectorFormErrors, "runParameters" | "fixtureTypes">;
}): { rows: (string | undefined)[]; list: string[] } {
  let scalarAt = 0;
  let entityAt = 0;
  return {
    rows: rows.map((row) =>
      "entity" in row
        ? errors.fixtureTypes?.rows[entityAt++]
        : errors.runParameters?.rows[scalarAt++],
    ),
    list: [errors.fixtureTypes?.list, errors.runParameters?.list].filter(
      (message): message is string => message !== undefined,
    ),
  };
}

/** The options a scalar row offers as defaults: the stored ones while their text is unedited. */
export function scalarOptionsOf(row: RunParameterRow): string[] {
  const loaded = row.loadedOptions;
  if (loaded && loaded.text === row.options && loaded.type === row.type) {
    return loaded.values.map(String);
  }
  return row.options
    .split(",")
    .map((option) => option.trim())
    .filter((option) => option !== "");
}

function sameRows<Row>(before: readonly Row[], after: readonly Row[]): boolean {
  return before.length === after.length && before.every((row, at) => row === after[at]);
}
