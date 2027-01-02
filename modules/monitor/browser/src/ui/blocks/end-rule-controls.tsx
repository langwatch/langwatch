/**
 * When a conversation ends, part of the conversation level: on the reserved attribute, on one
 * condition over its traces, or after quiet minutes. Each issue shows on its own control.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 */
import { Button, HStack, IconButton, Text, VStack } from "@langwatch/design-system/primitives";
import { ToggleRow } from "@langwatch/design-system/toggle-row";
import {
  conditionLabel,
  type EndRuleDraft,
  type EndRuleIssues,
  parseConditionWords,
  type QueryCondition,
} from "@langwatch/monitor-contract/draft";
import { Plus, X } from "lucide-react";

import { ConditionPopover } from "./condition-popover.tsx";
import { EndRuleSwitches } from "./end-rule-switches.tsx";

function IssueText({ issue, testId }: { issue: string | undefined; testId: string }) {
  if (!issue) return null;
  return (
    <Text textStyle="xs" color="fg.error" role="alert" data-testid={testId}>
      {issue}
    </Text>
  );
}

/** The "Also ends when" condition as a chip, or the button that adds one. */
function AlsoEndsWhen({
  endRule,
  onChange,
}: {
  endRule: EndRuleDraft;
  onChange: (endRule: EndRuleDraft) => void;
}) {
  const condition: QueryCondition | undefined =
    endRule.alsoEndsWhen === null ? undefined : { text: endRule.alsoEndsWhen, kind: "custom" };
  const onSave = (next: QueryCondition) => onChange({ ...endRule, alsoEndsWhen: next.text });
  const onRemove = () => onChange({ ...endRule, alsoEndsWhen: null });
  if (!condition) {
    return (
      <ConditionPopover
        scope="conversation_end"
        title="Also ends when a trace has"
        onSave={onSave}
        trigger={
          <Button
            size="xs"
            variant="outline"
            borderStyle="dashed"
            fontWeight="normal"
            color="fg.muted"
            data-testid="end-rule-add-condition"
          >
            <Plus size={12} />
            Add condition
          </Button>
        }
      />
    );
  }
  const label = conditionLabel(condition);
  return (
    <HStack
      gap={0}
      borderWidth="1px"
      borderColor="border"
      borderRadius="md"
      bg="bg.panel"
      data-testid="end-rule-condition"
    >
      <ConditionPopover
        scope="conversation_end"
        title="Also ends when a trace has"
        condition={condition}
        onSave={onSave}
        onRemove={onRemove}
        trigger={
          <Button
            size="xs"
            variant="ghost"
            fontWeight="normal"
            title={parseConditionWords(condition) ? undefined : condition.text}
          >
            {label}
          </Button>
        }
      />
      <IconButton size="xs" variant="ghost" aria-label={`Remove ${label}`} onClick={onRemove}>
        <X size={12} />
      </IconButton>
    </HStack>
  );
}

export function EndRuleControls({
  endRule,
  onChange,
  issues = {},
}: {
  endRule: EndRuleDraft;
  onChange: (endRule: EndRuleDraft) => void;
  issues?: EndRuleIssues | undefined;
}) {
  return (
    <VStack align="stretch" gap={2} data-testid="end-rule">
      <EndRuleSwitches endRule={endRule} onChange={onChange} issues={issues} />
      <ToggleRow
        on={endRule.alsoEndsWhen !== null}
        label="A trace matches a condition"
        hint="Optional"
      >
        <AlsoEndsWhen endRule={endRule} onChange={onChange} />
      </ToggleRow>
      <IssueText issue={issues.quietMinutes} testId="end-rule-quiet-issue" />
      <IssueText issue={issues.alsoEndsWhen} testId="end-rule-condition-issue" />
      <IssueText issue={issues.rule} testId="end-rule-issue" />
    </VStack>
  );
}
