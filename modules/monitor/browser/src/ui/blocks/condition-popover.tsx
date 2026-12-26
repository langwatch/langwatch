/**
 * A condition's popover, anchored to whatever opens it: a sentence token, a filter chip or an
 * add link. Done prints the words back to a condition; Remove drops it.
 */
import { Popover } from "@langwatch/design-system/popover";
import { useState, type ReactElement } from "react";

import {
  parseConditionWords,
  printCondition,
  type ConditionScope,
  type QueryCondition,
} from "../../model/online-evaluation-query-words.ts";
import { ConditionForm } from "./condition-form.tsx";

export function ConditionPopover({
  condition,
  trigger,
  disabled,
  onSave,
  onRemove,
  scope,
  title,
}: {
  condition?: QueryCondition;
  scope?: ConditionScope;
  title?: string;
  trigger: ReactElement;
  disabled?: boolean;
  onSave: (condition: QueryCondition) => void;
  onRemove?: () => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const words = condition ? parseConditionWords(condition) : undefined;

  return (
    <Popover.Root
      open={isOpen && !disabled}
      onOpenChange={({ open }) => setIsOpen(open)}
      positioning={{ placement: "bottom-start" }}
      lazyMount
      unmountOnExit
    >
      <Popover.Trigger asChild disabled={disabled}>
        {trigger}
      </Popover.Trigger>
      <Popover.Content width="340px" aria-label="Condition">
        <Popover.Body padding={3}>
          <ConditionForm
            condition={condition}
            words={words}
            scope={scope}
            title={title}
            onDone={(next) => {
              onSave(printCondition(next));
              setIsOpen(false);
            }}
            onRemove={
              onRemove
                ? () => {
                    onRemove();
                    setIsOpen(false);
                  }
                : undefined
            }
          />
        </Popover.Body>
      </Popover.Content>
    </Popover.Root>
  );
}
