import { Menu } from "@langwatch/design-system/menu";
import { Button } from "@langwatch/design-system/primitives";
import { ChevronDown, Database, DatabaseZap, Download, FlaskConical } from "lucide-react";

/**
 * What the reviewer can do with every annotation the list holds: download it, hand its
 * traces to a dataset (an existing one or a new one), or ask Langy for scenarios from it.
 * `onCreateScenario` is absent where Langy cannot be asked, and then the item is not offered.
 */
export function AnnotationExportMenu({
  onDownloadCsv,
  onAddToDataset,
  onCreateDataset,
  onCreateScenario,
}: {
  onDownloadCsv: () => void;
  onAddToDataset: () => void;
  onCreateDataset: () => void;
  onCreateScenario?: () => void;
}) {
  return (
    <Menu.Root positioning={{ placement: "bottom-end" }}>
      <Menu.Trigger asChild>
        <Button variant="outline" data-testid="annotations-export-menu">
          <Download size={16} /> Export <ChevronDown size={16} />
        </Button>
      </Menu.Trigger>
      <Menu.Content>
        <Menu.Item value="download-csv" onClick={onDownloadCsv}>
          <Download size={14} /> Download CSV
        </Menu.Item>
        <Menu.Item value="add-to-dataset" onClick={onAddToDataset}>
          <Database size={14} /> Add to dataset
        </Menu.Item>
        <Menu.Item value="create-dataset" onClick={onCreateDataset}>
          <DatabaseZap size={14} /> Create dataset
        </Menu.Item>
        {onCreateScenario && (
          <Menu.Item value="create-scenario" onClick={onCreateScenario}>
            <FlaskConical size={14} /> Create scenario from these annotations
          </Menu.Item>
        )}
      </Menu.Content>
    </Menu.Root>
  );
}
