import { CodePreview } from "@langwatch/design-system/code-preview";
import { Button, Table, Text } from "@langwatch/design-system/primitives";

/** The toggle a tenant row shows for its stored report, or that it has none. */
export function UpgradeTenantReportToggle({
  report,
  expanded,
  onToggle,
}: {
  report: unknown;
  expanded: boolean;
  onToggle: () => void;
}) {
  if (report == null) {
    return (
      <Text textStyle="sm" color="fg.muted">
        No report
      </Text>
    );
  }
  return (
    <Button size="xs" variant="outline" onClick={onToggle}>
      {expanded ? "Hide report" : "Show report"}
    </Button>
  );
}

/** The tenant's stored report as JSON, in a full-width row under the tenant's row. */
export function UpgradeTenantReportRow({ report, colSpan }: { report: unknown; colSpan: number }) {
  return (
    <Table.Row>
      <Table.Cell colSpan={colSpan}>
        <CodePreview
          code={JSON.stringify(report, null, 2)}
          language="json"
          filename="Migration report"
          compact
          lineNumbers
          maxHeight="320px"
        />
      </Table.Cell>
    </Table.Row>
  );
}
