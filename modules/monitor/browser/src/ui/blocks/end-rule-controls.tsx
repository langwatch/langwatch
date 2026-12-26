/**
 * When a conversation ends, part of the conversation level: on the reserved attribute, on one
 * condition over its traces, or after quiet minutes. Each issue shows on its own control.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 */
import {
  Button,
  chakra,
  Code,
  HStack,
  IconButton,
  Input,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Switch } from "@langwatch/design-system/switch";
import { ToggleRow } from "@langwatch/design-system/toggle-row";
import { Plus, X } from "lucide-react";
import { useId } from "react";

import type { EndRuleDraft, EndRuleIssues } from "../../model/online-evaluation-end-rule.ts";
import {
  conditionLabel,
  parseConditionWords,
  type QueryCondition,
} from "../../model/online-evaluation-query-words.ts";
import { ConditionPopover } from "./condition-popover.tsx";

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
  const id = useId();
  const attributeId = `${id}-attribute`;
  const quietId = `${id}-quiet`;
  return (
    <VStack align="stretch" gap={2} data-testid="end-rule">
      <ToggleRow
        on={endRule.onEndedAttribute}
        label={
          <chakra.label
            htmlFor={attributeId}
            cursor="pointer"
            data-testid="end-rule-attribute-label"
          >
            The agent marks it ended
          </chakra.label>
        }
        hint={
          <>
            A trace sets <Code fontSize="xs">langwatch.conversation.ended</Code>
          </>
        }
      >
        <Switch
          size="sm"
          ids={{ hiddenInput: attributeId }}
          inputProps={{ "aria-label": "Ends when a trace marks it ended" }}
          checked={endRule.onEndedAttribute}
          onCheckedChange={({ checked }) => onChange({ ...endRule, onEndedAttribute: checked })}
          data-testid="end-rule-attribute"
        />
      </ToggleRow>
      <ToggleRow
        on={endRule.isQuietOn}
        label={
          <chakra.label htmlFor={quietId} cursor="pointer" data-testid="end-rule-quiet-label">
            It goes quiet
          </chakra.label>
        }
        hint={
          <>
            No new trace for{" "}
            <Input
              size="xs"
              width="48px"
              marginX={1}
              inputMode="numeric"
              aria-label="Quiet minutes"
              aria-invalid={issues.quietMinutes ? true : undefined}
              disabled={!endRule.isQuietOn}
              value={endRule.quietMinutes}
              onChange={(event) => onChange({ ...endRule, quietMinutes: event.target.value })}
              data-testid="end-rule-quiet-minutes"
            />{" "}
            minutes
          </>
        }
      >
        <Switch
          size="sm"
          ids={{ hiddenInput: quietId }}
          inputProps={{ "aria-label": "Ends after quiet minutes" }}
          checked={endRule.isQuietOn}
          onCheckedChange={({ checked }) => onChange({ ...endRule, isQuietOn: checked })}
          data-testid="end-rule-quiet"
        />
      </ToggleRow>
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
