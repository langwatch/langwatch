import { Menu } from "@langwatch/design-system/menu";
import { Box, Button, Text } from "@langwatch/design-system/primitives";
import { Activity, ChevronDown, Database, type LucideIcon, PencilLine } from "lucide-react";

import {
  datasetIdOf,
  datasetSourceOf,
  monitorSourceOf,
  TRACES_SOURCE,
  TYPED_SOURCE,
} from "../../model/judge-test-source.ts";

type Named = Readonly<{ id: string; name: string }>;

function iconOf(source: string): LucideIcon {
  if (source === TYPED_SOURCE) return PencilLine;
  return datasetIdOf(source) === undefined ? Activity : Database;
}

/** What the picked source is called. */
function nameOf({
  source,
  evaluations,
  datasets,
}: {
  source: string;
  evaluations: readonly Named[];
  datasets: readonly Named[];
}): string {
  if (source === TYPED_SOURCE) return "Typed rows";
  const evaluation = evaluations.find(({ id }) => monitorSourceOf(id) === source);
  const dataset = datasets.find(({ id }) => datasetSourceOf(id) === source);
  return evaluation?.name ?? dataset?.name ?? "Traces";
}

/** "Examples from": the member's traces, a query an online evaluation runs, a dataset or typed. */
export function JudgeTestSourceMenu({
  source,
  onPick,
  evaluations,
  datasets,
  retryDatasets,
}: {
  source: string;
  onPick: (source: string) => void;
  /** The online evaluations running this evaluator whose query gives its variables. */
  evaluations: readonly Named[];
  datasets: readonly Named[];
  /** Set when the datasets could not be listed. */
  retryDatasets?: (() => void) | undefined;
}) {
  const Icon = iconOf(source);
  const groups = [
    {
      title: undefined,
      items: [
        { value: TRACES_SOURCE, name: "Traces" },
        { value: TYPED_SOURCE, name: "Typed rows" },
      ],
    },
    {
      title: "Online evaluations using it",
      items: evaluations.map(({ id, name }) => ({ value: monitorSourceOf(id), name })),
    },
    {
      title: "Datasets",
      items: datasets.map(({ id, name }) => ({ value: datasetSourceOf(id), name })),
    },
  ];
  return (
    <Menu.Root lazyMount unmountOnExit positioning={{ sameWidth: true }}>
      <Menu.Trigger asChild>
        <Button
          variant="outline"
          size="sm"
          width="full"
          justifyContent="flex-start"
          bg="bg.panel"
          fontWeight="normal"
          data-testid="judge-test-source"
        >
          <Text as="span" color="fg.muted">
            Examples from
          </Text>
          <Icon size={14} aria-hidden />
          <Text as="span" fontWeight="medium" truncate>
            {nameOf({ source, evaluations, datasets })}
          </Text>
          <Box as="span" marginInlineStart="auto" color="fg.muted">
            <ChevronDown size={14} aria-hidden />
          </Box>
        </Button>
      </Menu.Trigger>
      <Menu.Content maxHeight="360px" overflowY="auto">
        {groups
          .filter(({ items }) => items.length > 0)
          .map(({ title, items }) => (
            <Menu.RadioItemGroup
              key={title ?? "own"}
              title={title}
              value={source}
              onValueChange={({ value }) => onPick(value)}
            >
              {items.map(({ value, name }) => (
                <Menu.RadioItem key={value} value={value}>
                  {name}
                </Menu.RadioItem>
              ))}
            </Menu.RadioItemGroup>
          ))}
        {retryDatasets && (
          <Menu.Item value="retry-datasets" closeOnSelect={false} onSelect={retryDatasets}>
            Couldn't list the datasets. Retry
          </Menu.Item>
        )}
      </Menu.Content>
    </Menu.Root>
  );
}
