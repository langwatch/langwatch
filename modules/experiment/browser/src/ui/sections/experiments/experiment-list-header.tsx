import { ListTable } from "@langwatch/design-system/list-table";
import { Table } from "@langwatch/design-system/primitives";

/** The table's header, which stays while the rows load. */
export function ExperimentListHeader() {
  return (
    <Table.Header>
      <Table.Row>
        <ListTable.ColumnHeader width="40px" label="Select for comparison" />
        <ListTable.ColumnHeader width="40px" label="Open or close the row" />
        <ListTable.ColumnHeader width="23%">Experiment</ListTable.ColumnHeader>
        <ListTable.ColumnHeader width="27%">Result, latest run</ListTable.ColumnHeader>
        <ListTable.ColumnHeader width="96px">Trend</ListTable.ColumnHeader>
        <ListTable.ColumnHeader width="8%">Runs</ListTable.ColumnHeader>
        <ListTable.ColumnHeader width="8%" align="end">
          Cost, latest run
        </ListTable.ColumnHeader>
        <ListTable.ColumnHeader width="10%">Status</ListTable.ColumnHeader>
        <ListTable.ColumnHeader width="10%">Last run</ListTable.ColumnHeader>
        <ListTable.ActionHeader />
      </Table.Row>
    </Table.Header>
  );
}
