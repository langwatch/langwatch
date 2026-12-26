/**
 * The level settings: the level picker and, for a conversation, when it ends, for a batch, when it
 * runs and what it judges. Plain words shows them in the level token's popover, Variables as rows.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 * @see modules/monitor/specs/online-evaluation-editor-batch-level.feature
 */
import { Separator, Text, VStack } from "@langwatch/design-system/primitives";
import type { MonitorBatchPeriod } from "@langwatch/monitor-contract";

import {
  scheduleOf,
  type BatchSchedule,
  type BatchSlot,
} from "../../model/online-evaluation-batch.ts";
import {
  DEFAULT_END_RULE,
  type EndRuleDraft,
  type EndRuleIssues,
} from "../../model/online-evaluation-end-rule.ts";
import type { EditorLevel, LevelChoice } from "../../model/online-evaluation-query-words.ts";
import { SettingRow } from "../elements/setting-row.tsx";
import { BatchControls } from "./batch-controls.tsx";
import { EndRuleControls } from "./end-rule-controls.tsx";
import { LevelPicker } from "./level-picker.tsx";

/** The level and its settings as the form holds them. */
export type LevelSettingsValue = Readonly<{
  /** What one judged item is: a trace or a conversation, at batch level too. */
  level: EditorLevel;
  isBatch: boolean;
  onLevelChange: (choice: LevelChoice) => void;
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

/** The level popover's body: the picker, then when a conversation ends or when a batch runs. */
export function LevelSettings({ settings }: { settings: LevelSettingsValue }) {
  return (
    <VStack align="stretch" gap={2.5} width="400px" data-testid="level-settings">
      <SettingRow label="Every">
        <LevelPicker size="xs" level={levelChoiceOf(settings)} onChange={settings.onLevelChange} />
      </SettingRow>
      {(isConversationLevel(settings) || settings.isBatch) && <Separator />}
      {isConversationLevel(settings) && (
        <VStack align="stretch" gap={2}>
          <VStack align="stretch" gap={0.5}>
            <Text textStyle="sm" fontWeight="medium">
              When a conversation ends
            </Text>
            <Text textStyle="xs" color="fg.muted" data-testid="end-rule-intro">
              Each conversation is judged once, when it ends. It ends at the first of these:
            </Text>
          </VStack>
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
