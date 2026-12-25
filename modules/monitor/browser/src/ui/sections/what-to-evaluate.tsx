/**
 * The editor's "What to evaluate" section: Plain words, Variables and Query over one statement.
 * The tabs and their notices are the design system's; the statement and its parse come from
 * useWhatToEvaluate.
 */
import { Alert, VStack } from "@langwatch/design-system/primitives";
import { StatementEditorTabs } from "@langwatch/design-system/statement-editor";

import { lentQueryInput } from "../../behavior/lent-query-editor.tsx";
import { useLangyEdit } from "../../behavior/use-langy-edit.ts";
import { useProjectFields } from "../../behavior/use-project-fields.ts";
import { useUpstreamEvaluations } from "../../behavior/use-upstream-evaluations.ts";
import type { WhatToEvaluate } from "../../behavior/use-what-to-evaluate.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import type { EndRuleIssues } from "../../model/online-evaluation-end-rule.ts";
import type { SentenceReading } from "../../model/online-evaluation-judge.ts";
import type { LitParts, MatchedItems } from "../../model/online-evaluation-langy-edit.ts";
import type { EditorLevel } from "../../model/online-evaluation-query-words.ts";
import { UPSTREAM_VARIABLE_NAMES } from "../../model/online-evaluation-variable-mapping.ts";
import type { LevelSettingsValue } from "../blocks/level-settings.tsx";
import { PlainWordsSentence } from "../blocks/plain-words-sentence.tsx";
import { QueryVariablesRows } from "../blocks/query-variables-rows.tsx";
import { EditorSection } from "../elements/editor-section.tsx";
import { EditWithLangy } from "./edit-with-langy.tsx";

const TABS = [
  { value: "plain", label: "Plain words" },
  { value: "variables", label: "Variables" },
  { value: "query", label: "Query" },
];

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
  const window = isBatch ? " Each batch reads only its own window." : "";
  return `Write a statement over ${items}, such as ${select} FROM ${items}.${window}`;
}

/** The Variables tab; it reads the project's span names and metadata keys only while open. */
function VariablesPane({
  what,
  projectId,
  upstreamNames,
  unreadNames,
  levelSettings,
}: {
  what: WhatToEvaluate;
  projectId: string | undefined;
  upstreamNames: readonly string[];
  unreadNames: readonly string[] | undefined;
  levelSettings: LevelSettingsValue;
}) {
  const projectFields = useProjectFields({ projectId });
  return (
    <QueryVariablesRows
      parts={what.parts}
      isEditable={what.isEditableInWords}
      onChange={what.editParts}
      upstreamNames={upstreamNames}
      unreadNames={unreadNames}
      levelSettings={levelSettings}
      projectFields={projectFields}
    />
  );
}

/** The Plain words pane, reading the project's fields only while it shows. */
function PlainWordsPane({
  what,
  projectId,
  reading,
  levelSettings,
  isUpstream,
  lit,
}: {
  what: WhatToEvaluate;
  projectId: string | undefined;
  reading: SentenceReading | undefined;
  levelSettings: LevelSettingsValue;
  isUpstream: boolean;
  lit: LitParts;
}) {
  const projectFields = useProjectFields({ projectId });
  return (
    <PlainWordsSentence
      parts={what.parts}
      isEditable={what.isEditableInWords}
      onChange={what.editParts}
      reading={reading}
      levelSettings={levelSettings}
      projectFields={projectFields}
      reservedNames={isUpstream ? UPSTREAM_VARIABLE_NAMES : []}
      lit={lit}
    />
  );
}

export function WhatToEvaluateSection({
  what,
  reading,
  endRuleIssues,
  unreadNames,
  matched,
}: {
  /** The variables the judge's prompt never names, marked on their rows. */
  unreadNames?: readonly string[];
  what: WhatToEvaluate;
  /** How the plain-words sentence ends for the engine picked. */
  reading?: SentenceReading;
  /** What stops the end rule from being saved, shown on its controls. */
  endRuleIssues?: EndRuleIssues | undefined;
  /** How many items the statement matches a day, shown beside what Langy changed. */
  matched?: MatchedItems | undefined;
}) {
  const host = useMonitorHost();
  const isMicrobatchOn = host.isEditorEnabled() === true;
  const upstreamIds = what.runsAfter;
  const isUpstream = isMicrobatchOn && upstreamIds.length > 0;
  const { nameOf } = useUpstreamEvaluations();
  const upstreamNames = isUpstream ? upstreamIds.map((id) => nameOf(id) ?? id) : [];
  const projectId = host.scope().projectId;
  const langy = useLangyEdit({ what, firstTab: "plain" });
  const canEditWithLangy = isMicrobatchOn && host.hasPermission("evaluations:manage");
  const renderInput = lentQueryInput({
    projectId,
    isBatch: what.isBatch,
    litLines: langy.litLines,
  });
  const levelSettings: LevelSettingsValue = {
    level: what.level,
    isBatch: what.isBatch,
    onLevelChange: what.setLevel,
    endRule: what.endRule,
    onEndRuleChange: what.setEndRule,
    endRuleIssues: endRuleIssues ?? what.endRuleIssues,
    schedule: what.schedule,
    onPeriodChange: what.setBatchPeriod,
    onSlotChange: what.setBatchSlot,
    onWindowDaysChange: what.setBatchWindowDays,
    onBatchItemChange: what.setBatchItem,
  };

  return (
    <StatementEditorTabs
      tabs={TABS}
      tab={langy.tab}
      onTabChange={langy.setTab}
      check={what.check}
      isEditableInWords={what.isEditableInWords}
      isBeyondWords={what.isBeyondWords}
      onRetry={what.retry}
      notices={what.isMicrobatch && what.isConfirmed && !isUpstream && <MicrobatchNotice />}
      query={{
        statement: what.statement,
        onChange: what.writeStatement,
        renderInput,
        emptyHint: emptyHintOf({ level: what.level, isBatch: what.isBatch }),
      }}
      panes={{
        plain: (
          <PlainWordsPane
            what={what}
            projectId={projectId}
            reading={reading}
            levelSettings={levelSettings}
            isUpstream={isUpstream}
            lit={langy.litParts}
          />
        ),
        variables: (
          <VariablesPane
            what={what}
            projectId={projectId}
            upstreamNames={upstreamNames}
            unreadNames={unreadNames}
            levelSettings={levelSettings}
          />
        ),
      }}
      renderFrame={({ tabs, body }) => (
        <EditorSection number={1} title="What to evaluate" testId="what-to-evaluate" actions={tabs}>
          <VStack align="stretch" gap={2}>
            {body}
            {canEditWithLangy && projectId && (
              <EditWithLangy edit={langy} what={what} projectId={projectId} matched={matched} />
            )}
          </VStack>
        </EditorSection>
      )}
    />
  );
}
