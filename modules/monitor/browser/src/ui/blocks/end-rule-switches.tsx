/**
 * The ways a conversation ends that need no condition: the agent marks it ended, or it goes quiet.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 */
import { chakra, Code, Input } from "@langwatch/design-system/primitives";
import { Switch } from "@langwatch/design-system/switch";
import { ToggleRow } from "@langwatch/design-system/toggle-row";
import type { EndRuleDraft, EndRuleIssues } from "@langwatch/monitor-contract/draft";
import { useId } from "react";

export function EndRuleSwitches({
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
    <>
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
    </>
  );
}
