/**
 * A condition's popover, anchored to whatever opens it: a sentence token, a filter chip or an
 * add link. Done prints the words back to a condition; Remove drops it. Closed without either, it
 * opens again on what was filled in.
 */
import { Popover } from "@langwatch/design-system/popover";
import {
  type ConditionScope,
  parseConditionWords,
  printCondition,
  type QueryCondition,
} from "@langwatch/monitor-contract/draft";
import { useState, type ReactElement } from "react";

import {
  type ConditionDraft,
  conditionDraftOf,
  type EndsConversation,
  keptConditionDraftOf,
} from "../../model/condition-draft.ts";
import { ConditionForm } from "./condition-form.tsx";

export function ConditionPopover({
  condition,
  trigger,
  disabled,
  onSave,
  onRemove,
  onEnds,
  scope = "trace",
  title,
}: {
  condition?: QueryCondition;
  scope?: ConditionScope;
  title?: string;
  trigger: ReactElement;
  disabled?: boolean;
  onSave: (condition: QueryCondition) => void;
  onRemove?: () => void;
  /** Judges ended conversations instead of traces; absent where the level does not change. */
  onEnds?: EndsConversation | undefined;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [kept, setKept] = useState<ConditionDraft>();
  const words = condition ? parseConditionWords(condition) : undefined;
  const opensOn = conditionDraftOf({ condition, words, scope });
  // A new condition left half written goes when its level no longer offers the field.
  const draft = (condition ? kept : keptConditionDraftOf({ kept, scope })) ?? opensOn;
  const settle = (act: () => void) => {
    act();
    setKept(undefined);
    setIsOpen(false);
  };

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
            draft={draft}
            onDraft={setKept}
            onDone={(next) => settle(() => onSave(printCondition(next)))}
            onEnds={onEnds && ((endRule) => settle(() => onEnds(endRule)))}
            onRemove={onRemove && (() => settle(onRemove))}
          />
        </Popover.Body>
      </Popover.Content>
    </Popover.Root>
  );
}
