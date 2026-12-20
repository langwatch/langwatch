/**
 * When a conversation ends, part of the conversation level: on the reserved attribute, on one
 * condition over its traces, or after quiet minutes. Each issue shows on its own control.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 */
import { Checkbox } from "@langwatch/design-system/checkbox";
import {
  Button,
  Code,
  HStack,
  IconButton,
  Input,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Plus, X } from "lucide-react";

import type { EndRuleDraft, EndRuleIssues } from "../../model/online-evaluation-end-rule.ts";
import {
  conditionLabel,
  conditionWords,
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
            title={conditionWords(condition) ? undefined : condition.text}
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
      <Checkbox
        size="sm"
        checked={endRule.onEndedAttribute}
        onCheckedChange={({ checked }) => onChange({ ...endRule, onEndedAttribute: !!checked })}
        data-testid="end-rule-attribute"
      >
        <Text as="span" textStyle="sm">
          A trace sets <Code fontSize="xs">langwatch.conversation.ended</Code>
        </Text>
      </Checkbox>
      <HStack gap={2} flexWrap="wrap">
        <Text textStyle="sm" color="fg.muted">
          Or a trace has
        </Text>
        <AlsoEndsWhen endRule={endRule} onChange={onChange} />
      </HStack>
      <IssueText issue={issues.alsoEndsWhen} testId="end-rule-condition-issue" />
      <HStack gap={2}>
        <Checkbox
          size="sm"
          checked={endRule.isQuietOn}
          onCheckedChange={({ checked }) => onChange({ ...endRule, isQuietOn: !!checked })}
          data-testid="end-rule-quiet"
        >
          <Text as="span" textStyle="sm">
            Or after
          </Text>
        </Checkbox>
        <Input
          size="xs"
          width="64px"
          inputMode="numeric"
          aria-label="Quiet minutes"
          aria-invalid={issues.quietMinutes ? true : undefined}
          disabled={!endRule.isQuietOn}
          value={endRule.quietMinutes}
          onChange={(event) => onChange({ ...endRule, quietMinutes: event.target.value })}
          data-testid="end-rule-quiet-minutes"
        />
        <Text textStyle="sm" color={endRule.isQuietOn ? undefined : "fg.muted"}>
          minutes with no new trace
        </Text>
      </HStack>
      <IssueText issue={issues.quietMinutes} testId="end-rule-quiet-issue" />
      <IssueText issue={issues.rule} testId="end-rule-issue" />
    </VStack>
  );
}
