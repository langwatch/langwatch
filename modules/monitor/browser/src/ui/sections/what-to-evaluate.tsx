/**
 * The editor's "What to evaluate" section: Plain words, Variables and Query over one statement.
 * The tabs and their notices are the design system's; the statement and its parse come from
 * useWhatToEvaluate.
 */
import type { CodeLineTone } from "@langwatch/design-system/code-textarea";
import { Alert, VStack } from "@langwatch/design-system/primitives";
import {
  StatementEditorTabs,
  StatementQueryEditor,
} from "@langwatch/design-system/statement-editor";
import { useState } from "react";

import { useUpstreamEvaluations } from "../../behavior/use-upstream-evaluations.ts";
import type { WhatToEvaluate } from "../../behavior/use-what-to-evaluate.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { periodConditionsOf } from "../../model/online-evaluation-batch.ts";
import type { EndRuleIssues } from "../../model/online-evaluation-end-rule.ts";
import type { SentenceReading } from "../../model/online-evaluation-judge.ts";
import { queryLineRoles, type QueryLineRole } from "../../model/online-evaluation-query-roles.ts";
import type { EditorLevel } from "../../model/online-evaluation-query-words.ts";
import type { LevelSettingsValue } from "../blocks/level-settings.tsx";
import { PlainWordsSentence } from "../blocks/plain-words-sentence.tsx";
import { QueryVariablesRows } from "../blocks/query-variables-rows.tsx";
import { EditorSection } from "../elements/editor-section.tsx";

const TABS = [
  { value: "plain", label: "Plain words" },
  { value: "variables", label: "Variables" },
  { value: "query", label: "Query" },
];

/** What the judge reads (the selections) is orange, the filters (WHERE) blue. */
const ROLE_TONE: Record<QueryLineRole, CodeLineTone> = { selection: "orange", filter: "blue" };

/** The tone of each line of the statement, by the role the line plays in it. */
function toneLines(statement: string): (line: string, index: number) => CodeLineTone | undefined {
  const tones = queryLineRoles(statement).map((role) => (role ? ROLE_TONE[role] : undefined));
  return (_, index) => tones[index];
}

/** A query that needs ClickHouse is judged a minute after the trace settles. */
function MicrobatchNotice() {
  return (
    <Alert.Root status="info" size="sm" data-testid="what-microbatch">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>Checked once a minute</Alert.Title>
        <Alert.Description>
          This query reads more than one trace can answer, so traces are checked once a minute.
          Results come about a minute after a trace settles.
        </Alert.Description>
      </Alert.Content>
    </Alert.Root>
  );
}

/** What the empty Query tab suggests writing at the level picked. */
function emptyHintOf({ level, isBatch }: { level: EditorLevel; isBatch: boolean }): string {
  const isConversation = level === "conversation";
  const items = isConversation ? "conversations" : "traces";
  const select = isConversation ? "SELECT TraceId, ConversationId" : "SELECT TraceId";
  const where = isBatch ? ` WHERE ${periodConditionsOf(level).join(" AND ")}` : "";
  const window = isBatch ? " in the window" : "";
  return `Write a statement over ${items}${window}, such as ${select} FROM ${items}${where}.`;
}

export function WhatToEvaluateSection({
  what,
  reading,
  endRuleIssues,
  unreadNames,
}: {
  /** The variables the judge's prompt never names, marked on their rows. */
  unreadNames?: readonly string[];
  what: WhatToEvaluate;
  /** How the plain-words sentence ends for the engine picked. */
  reading?: SentenceReading;
  /** What stops the end rule from being saved, shown on its controls. */
  endRuleIssues?: EndRuleIssues | undefined;
}) {
  const [isQueryShown, setIsQueryShown] = useState(false);
  const isMicrobatchOn = useMonitorHost().isEditorEnabled() === true;
  const issues = what.check.status === "invalid" ? what.check.issues : [];
  const upstreamIds = what.runsAfter;
  const isUpstream = isMicrobatchOn && upstreamIds.length > 0;
  const { nameOf } = useUpstreamEvaluations();
  const upstreamNames = isUpstream ? upstreamIds.map((id) => nameOf(id) ?? id) : [];
  const lineTone = toneLines(what.statement);
  const levelSettings: LevelSettingsValue = {
    level: what.level,
    isBatch: what.isBatch,
    onLevelChange: what.setLevel,
    endRule: what.endRule,
    onEndRuleChange: what.setEndRule,
    endRuleIssues: endRuleIssues ?? what.endRuleIssues,
    schedule: what.schedule,
    onPeriodChange: what.setBatchPeriod,
    onBatchItemChange: what.setBatchItem,
  };

  return (
    <StatementEditorTabs
      tabs={TABS}
      check={what.check}
      isEditableInWords={what.isEditableInWords}
      isBeyondWords={what.isBeyondWords}
      onRetry={what.retry}
      notices={what.isMicrobatch && what.isConfirmed && !isUpstream && <MicrobatchNotice />}
      query={{
        statement: what.statement,
        onChange: what.writeStatement,
        lineTone,
        emptyHint: emptyHintOf({ level: what.level, isBatch: what.isBatch }),
      }}
      panes={{
        plain: (
          <PlainWordsSentence
            parts={what.parts}
            isEditable={what.isEditableInWords}
            onChange={what.editParts}
            reading={reading}
            levelSettings={levelSettings}
          />
        ),
        variables: (
          <VStack align="stretch" gap={3}>
            <QueryVariablesRows
              parts={what.parts}
              isEditable={what.isEditableInWords}
              onChange={what.editParts}
              isQueryShown={isQueryShown}
              onQueryShownChange={setIsQueryShown}
              upstreamNames={upstreamNames}
              unreadNames={unreadNames}
              levelSettings={levelSettings}
            />
            {isQueryShown && (
              <StatementQueryEditor
                statement={what.statement}
                issues={issues}
                onChange={what.writeStatement}
                lineTone={lineTone}
              />
            )}
          </VStack>
        ),
      }}
      renderFrame={({ tabs, body }) => (
        <EditorSection number={1} title="What to evaluate" testId="what-to-evaluate" actions={tabs}>
          {body}
        </EditorSection>
      )}
    />
  );
}
