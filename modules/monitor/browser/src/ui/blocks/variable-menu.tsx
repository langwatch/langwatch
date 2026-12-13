/** The menu a variable is picked from: each source the trace-level runtime can read. */
import { Menu } from "@langwatch/design-system/menu";
import { Text, VStack } from "@langwatch/design-system/primitives";
import type { ReactElement } from "react";

import {
  VARIABLE_SOURCES,
  type VariableSourceKey,
} from "../../model/online-evaluation-query-words.ts";

export function VariableMenu({
  trigger,
  disabled,
  onPick,
}: {
  trigger: ReactElement;
  disabled?: boolean;
  onPick: (source: VariableSourceKey) => void;
}) {
  return (
    <Menu.Root positioning={{ placement: "bottom-start" }}>
      <Menu.Trigger asChild disabled={disabled}>
        {trigger}
      </Menu.Trigger>
      <Menu.Content minWidth="260px">
        {VARIABLE_SOURCES.map((source) => (
          <Menu.Item
            key={source.key}
            value={source.key}
            onClick={() => onPick(source.key)}
            data-testid={`variable-source-${source.key}`}
          >
            <VStack align="start" gap={0}>
              <Text textStyle="sm">{source.label}</Text>
              <Text textStyle="xs" color="fg.muted">
                {source.detail}
              </Text>
            </VStack>
          </Menu.Item>
        ))}
      </Menu.Content>
    </Menu.Root>
  );
}
