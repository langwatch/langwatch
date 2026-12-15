import { ListTable } from "@langwatch/design-system/list-table";
import { Table } from "@langwatch/design-system/primitives";

/** The table's header, which stays while the rows load. */
export function ExperimentListHeader() {
  return (
    <Table.Header>
      <Table.Row>
        <Table.ColumnHeader width="40px" aria-label="Select for comparison" />
        <Table.ColumnHeader width="48px" aria-label="Open or close the row" />
        <Table.ColumnHeader width="25%">Experiment</Table.ColumnHeader>
        <Table.ColumnHeader width="29%">Result, latest run</Table.ColumnHeader>
        <Table.ColumnHeader width="10%">Runs</Table.ColumnHeader>
        <Table.ColumnHeader width="9%" textAlign="end">
          Cost, latest run
        </Table.ColumnHeader>
        <Table.ColumnHeader width="12%">Status</Table.ColumnHeader>
        <Table.ColumnHeader width="10%">Last run started</Table.ColumnHeader>
        <ListTable.ActionHeader />
      </Table.Row>
    </Table.Header>
  );
}
