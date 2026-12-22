/**
 * When a conversation ends, part of the conversation level: on the reserved attribute, on one
 * condition over its traces, or after quiet minutes. Each issue shows on its own control.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 */
import { Checkbox } from "@langwatch/design-system/checkbox";
import {
  Box,
  Button,
  chakra,
  Code,
  Grid,
  HStack,
  IconButton,
  Input,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Plus, X } from "lucide-react";
import { useId } from "react";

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
  const id = useId();
  const attributeId = `${id}-attribute`;
  const quietId = `${id}-quiet`;
  return (
    <VStack align="stretch" gap={1} data-testid="end-rule">
      <Grid templateColumns="20px minmax(0, 1fr)" columnGap={2} rowGap={2} alignItems="center">
        <Checkbox
          size="sm"
          aria-label="Ends when a trace marks it ended"
          ids={{ hiddenInput: attributeId }}
          checked={endRule.onEndedAttribute}
          onCheckedChange={({ checked }) => onChange({ ...endRule, onEndedAttribute: !!checked })}
          data-testid="end-rule-attribute"
        />
        <chakra.label
          htmlFor={attributeId}
          cursor="pointer"
          textStyle="sm"
          color={endRule.onEndedAttribute ? undefined : "fg.muted"}
          data-testid="end-rule-attribute-label"
        >
          A trace sets <Code fontSize="xs">langwatch.conversation.ended</Code>
        </chakra.label>
        <Checkbox
          size="sm"
          aria-label="Ends after quiet minutes"
          ids={{ hiddenInput: quietId }}
          checked={endRule.isQuietOn}
          onCheckedChange={({ checked }) => onChange({ ...endRule, isQuietOn: !!checked })}
          data-testid="end-rule-quiet"
        />
        <HStack gap={2}>
          <chakra.label
            htmlFor={quietId}
            cursor="pointer"
            textStyle="sm"
            color={endRule.isQuietOn ? undefined : "fg.muted"}
            data-testid="end-rule-quiet-label"
          >
            No new trace for
          </chakra.label>
          <Input
            size="xs"
            width="56px"
            inputMode="numeric"
            aria-label="Quiet minutes"
            aria-invalid={issues.quietMinutes ? true : undefined}
            disabled={!endRule.isQuietOn}
            value={endRule.quietMinutes}
            onChange={(event) => onChange({ ...endRule, quietMinutes: event.target.value })}
            data-testid="end-rule-quiet-minutes"
          />
          <Text textStyle="sm" color={endRule.isQuietOn ? undefined : "fg.muted"}>
            minutes
          </Text>
        </HStack>
        <Box />
        <HStack gap={2} flexWrap="wrap">
          <Text textStyle="sm" color="fg.muted">
            A trace has
          </Text>
          <AlsoEndsWhen endRule={endRule} onChange={onChange} />
        </HStack>
      </Grid>
      <IssueText issue={issues.quietMinutes} testId="end-rule-quiet-issue" />
      <IssueText issue={issues.alsoEndsWhen} testId="end-rule-condition-issue" />
      <IssueText issue={issues.rule} testId="end-rule-issue" />
    </VStack>
  );
}
