/**
 * The level settings: the level picker and, for a conversation, when it ends. Plain words shows
 * them in the level token's popover, Variables as its Level and Ends when rows.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 */
import { Text, VStack } from "@langwatch/design-system/primitives";

import {
  DEFAULT_END_RULE,
  type EndRuleDraft,
  type EndRuleIssues,
} from "../../model/online-evaluation-end-rule.ts";
import type { EditorLevel } from "../../model/online-evaluation-query-words.ts";
import { EndRuleControls } from "./end-rule-controls.tsx";
import { LevelPicker } from "./level-picker.tsx";

/** The level and its settings as the form holds them. */
export type LevelSettingsValue = Readonly<{
  level: EditorLevel;
  onLevelChange: (level: EditorLevel) => void;
  endRule: EndRuleDraft;
  onEndRuleChange: (endRule: EndRuleDraft) => void;
  endRuleIssues?: EndRuleIssues | undefined;
}>;

/** With no level settings handed in, the statement is a trace's and the level stays put. */
export const TRACE_LEVEL: LevelSettingsValue = {
  level: "trace",
  onLevelChange: () => {},
  endRule: DEFAULT_END_RULE,
  onEndRuleChange: () => {},
};

/** The end rule controls over the settings. */
export function EndRuleSettings({ settings }: { settings: LevelSettingsValue }) {
  return (
    <EndRuleControls
      endRule={settings.endRule}
      onChange={settings.onEndRuleChange}
      issues={settings.endRuleIssues}
    />
  );
}

/** The level popover's body: the picker, then when a conversation ends. */
export function LevelSettings({ settings }: { settings: LevelSettingsValue }) {
  return (
    <VStack align="stretch" gap={3} width="360px" data-testid="level-settings">
      <LevelPicker level={settings.level} onChange={settings.onLevelChange} />
      {settings.level === "conversation" && (
        <VStack align="stretch" gap={2}>
          <Text textStyle="xs" color="fg.subtle">
            Judged once, when the conversation ends. It ends when
          </Text>
          <EndRuleSettings settings={settings} />
        </VStack>
      )}
    </VStack>
  );
}
