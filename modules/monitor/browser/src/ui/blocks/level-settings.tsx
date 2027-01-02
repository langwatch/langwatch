/**
 * The level settings: the level picker and, for a conversation, when it ends, for a batch, when it
 * runs and what it judges. Simple shows them in the level token's popover, Variables as rows.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 * @see modules/monitor/specs/online-evaluation-editor-batch-level.feature
 */
import { Separator, Text, VStack } from "@langwatch/design-system/primitives";
import type { MonitorBatchPeriod } from "@langwatch/monitor-contract";
import {
  type BatchSchedule,
  type BatchSlot,
  DEFAULT_END_RULE,
  type EditorLevel,
  type EndRuleDraft,
  type EndRuleIssues,
  type LevelChoice,
  type QueryParts,
  scheduleOf,
} from "@langwatch/monitor-contract/draft";

import type { EndsConversation } from "../../model/condition-draft.ts";
import { SettingRow } from "../elements/setting-row.tsx";
import { BatchControls } from "./batch-controls.tsx";
import { EndRuleControls } from "./end-rule-controls.tsx";
import { LevelPicker } from "./level-picker.tsx";

/** The level and its settings as the form holds them. */
export type LevelSettingsValue = Readonly<{
  /** What one judged item is: a trace or a conversation, at batch level too. */
  level: EditorLevel;
  isBatch: boolean;
  /** Moves to the level picked: with the query that level had, or with the parts to keep. */
  onLevelChange: (choice: LevelChoice, keep?: QueryParts) => void;
  endRule: EndRuleDraft;
  onEndRuleChange: (endRule: EndRuleDraft) => void;
  endRuleIssues?: EndRuleIssues | undefined;
  schedule: BatchSchedule;
  onPeriodChange: (period: MonitorBatchPeriod) => void;
  onSlotChange: (slot: Partial<BatchSlot>) => void;
  onWindowDaysChange: (windowDays: number) => void;
  onBatchItemChange: (item: EditorLevel) => void;
}>;

/** With no level settings handed in, the statement is a trace's and the level stays put. */
export const TRACE_LEVEL: LevelSettingsValue = {
  level: "trace",
  isBatch: false,
  onLevelChange: () => {},
  endRule: DEFAULT_END_RULE,
  onEndRuleChange: () => {},
  schedule: scheduleOf({ period: "daily", minute: 0, timezone: "UTC" }),
  onPeriodChange: () => {},
  onSlotChange: () => {},
  onWindowDaysChange: () => {},
  onBatchItemChange: () => {},
};

/** The picker's choice for these settings. */
export function levelChoiceOf(settings: LevelSettingsValue): LevelChoice {
  return settings.isBatch ? "batch" : settings.level;
}

/** Whether these settings judge each conversation once it ends. */
export function isConversationLevel(settings: LevelSettingsValue): boolean {
  return !settings.isBatch && settings.level === "conversation";
}

/**
 * How a trace evaluation starts judging ended conversations; absent at any other level. `keep` is
 * what the query keeps: all it has, without the condition the end rule takes the place of.
 */
export function endsConversationOf({
  settings,
  keep,
}: {
  settings: LevelSettingsValue;
  keep: QueryParts;
}): EndsConversation | undefined {
  if (settings.isBatch || settings.level === "conversation") return undefined;
  return (endRule) => {
    settings.onLevelChange("conversation", keep);
    settings.onEndRuleChange(endRule);
  };
}

/** The level popover's body: the picker, then when a conversation ends or when a batch runs. */
export function LevelSettings({ settings }: { settings: LevelSettingsValue }) {
  return (
    <VStack align="stretch" gap={2.5} width="400px" data-testid="level-settings">
      <SettingRow label="Every">
        <LevelPicker
          size="xs"
          level={levelChoiceOf(settings)}
          onChange={(choice) => settings.onLevelChange(choice)}
        />
      </SettingRow>
      {(isConversationLevel(settings) || settings.isBatch) && <Separator />}
      {isConversationLevel(settings) && (
        <VStack align="stretch" gap={2}>
          <Text textStyle="sm" fontWeight="medium">
            When a conversation ends
          </Text>
          <EndRuleControls
            endRule={settings.endRule}
            onChange={settings.onEndRuleChange}
            issues={settings.endRuleIssues}
          />
        </VStack>
      )}
      {settings.isBatch && (
        <BatchControls
          schedule={settings.schedule}
          item={settings.level}
          onPeriodChange={settings.onPeriodChange}
          onSlotChange={settings.onSlotChange}
          onWindowDaysChange={settings.onWindowDaysChange}
          onItemChange={settings.onBatchItemChange}
        />
      )}
    </VStack>
  );
}
