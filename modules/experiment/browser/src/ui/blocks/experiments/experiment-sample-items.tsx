import { Table, Text } from "@langwatch/design-system/primitives";

import type { TestedOn } from "../../../model/experiments/experiment-list-tested-on.ts";
import { plural } from "../../../model/experiments/plural.ts";
import { PanelSection } from "./panel-section.tsx";
import { PanelTable } from "./panel-table.tsx";

/** How many fields a sample row shows as columns; the rest are left to the results page. */
const FIELDS_SHOWN = 4;

/** A few items of the latest run as a small table: one column per dataset field. */
export function ExperimentSampleItems({
  testedOn,
  datasetName,
}: {
  testedOn: TestedOn;
  datasetName: string | undefined;
}) {
  const { items, fields, examples } = testedOn;
  if (examples.length === 0) return null;
  const columns = fields.slice(0, FIELDS_SHOWN);
  return (
    <PanelSection
      title="Sample items"
      description={`${examples.length} of ${plural({ count: items, noun: "item" })}${datasetName ? ` in ${datasetName}` : ""}`}
    >
      <PanelTable tableLayout="fixed">
        <Table.Header>
          <Table.Row>
            {columns.map((field) => (
              <Table.ColumnHeader key={field}>{field}</Table.ColumnHeader>
            ))}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {examples.map((example, at) => (
            <Table.Row key={at}>
              {columns.map((field) => (
                <Table.Cell key={field} color="fg.muted">
                  <Text lineClamp={1} title={example[field]}>
                    {example[field] ?? ""}
                  </Text>
                </Table.Cell>
              ))}
            </Table.Row>
          ))}
        </Table.Body>
      </PanelTable>
    </PanelSection>
  );
}
