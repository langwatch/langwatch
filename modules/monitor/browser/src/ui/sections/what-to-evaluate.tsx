/**
 * The editor's "What to evaluate" section: Simple, Variables and Query over one statement.
 * The tabs and their notices are the design system's; the statement and its parse come from
 * useWhatToEvaluate.
 */
import { VStack } from "@langwatch/design-system/primitives";
import { StatementEditorTabs } from "@langwatch/design-system/statement-editor";
import type {
  EditorLevel,
  EndRuleIssues,
  SentenceReading,
} from "@langwatch/monitor-contract/draft";
import type { ComponentProps } from "react";

import type { LangyEdit } from "../../behavior/langy/use-langy-edit.ts";
import { lentQueryInput } from "../../behavior/lent-query-editor.tsx";
import { useProjectFields } from "../../behavior/use-project-fields.ts";
import { useUpstreamEvaluations } from "../../behavior/use-upstream-evaluations.ts";
import type { WhatToEvaluate } from "../../behavior/use-what-to-evaluate.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import type { LitParts, MatchedItems } from "../../model/online-evaluation-langy-edit.ts";
import { UPSTREAM_VARIABLE_NAMES } from "../../model/online-evaluation-variable-mapping.ts";
import type { LevelSettingsValue } from "../blocks/level-settings.tsx";
import { PlainWordsSentence } from "../blocks/plain-words-sentence.tsx";
import { QueryVariablesRows } from "../blocks/query-variables-rows.tsx";
import { EditorSection } from "../elements/editor-section.tsx";
import { EditWithLangy } from "./edit-with-langy.tsx";

type StatementTabs = ComponentProps<typeof StatementEditorTabs>;

const TABS = [
  { value: "plain", label: "Simple", needsWholeStatement: true },
  { value: "variables", label: "Variables" },
  { value: "query", label: "Query" },
];

const numberedFrame: NonNullable<StatementTabs["renderFrame"]> = ({ tabs, body }) => (
  <EditorSection number={1} title="What to evaluate" testId="what-to-evaluate" actions={tabs}>
    {body}
  </EditorSection>
);

/** What the empty Query tab suggests writing at the level picked. */
function emptyHintOf(level: EditorLevel): string {
  const isConversation = level === "conversation";
  const items = isConversation ? "conversations" : "traces";
  const select = isConversation ? "SELECT TraceId, ConversationId" : "SELECT TraceId";
  return `Write a statement over ${items}, such as ${select} FROM ${items}.`;
}

/** The Variables tab; it reads the project's span names and metadata keys only while open. */
function VariablesPane({
  what,
  projectId,
  upstreamNames,
  unreadNames,
  onReadVariable,
  levelSettings,
}: {
  what: WhatToEvaluate;
  projectId: string | undefined;
  upstreamNames: readonly string[];
  unreadNames: readonly string[] | undefined;
  onReadVariable: ((name: string) => void) | undefined;
  levelSettings: LevelSettingsValue;
}) {
  const projectFields = useProjectFields({ projectId });
  return (
    <QueryVariablesRows
      parts={what.parts}
      isEditable={what.isEditableInWords}
      isBeyondWords={what.isBeyondWords}
      onChange={what.editParts}
      upstreamNames={upstreamNames}
      unreadNames={unreadNames}
      onReadVariable={onReadVariable}
      levelSettings={levelSettings}
      projectFields={projectFields}
    />
  );
}

/** The Simple pane, reading the project's fields only while it shows. */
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
  onReadVariable,
  matched,
  langy,
  renderFrame = numberedFrame,
}: {
  /** What the tabs and the open one are drawn in; absent, the editor's first section. */
  renderFrame?: StatementTabs["renderFrame"];
  /** The variables the judge's prompt never names, marked under their rows. */
  unreadNames?: readonly string[];
  /** Writes one of them into the prompt; absent where the prompt is not edited here. */
  onReadVariable?: ((name: string) => void) | undefined;
  what: WhatToEvaluate;
  /** How the plain-words sentence ends for the engine picked. */
  reading?: SentenceReading;
  /** What stops the end rule from being saved, shown on its controls. */
  endRuleIssues?: EndRuleIssues | undefined;
  /** How many items the statement matches a day, shown beside what Langy changed. */
  matched?: MatchedItems | undefined;
  /** Edit with Langy and the tab open, held where the statement is: this section may unmount. */
  langy: LangyEdit;
}) {
  const host = useMonitorHost();
  const isMicrobatchOn = host.isEditorEnabled() === true;
  const upstreamIds = what.runsAfter;
  const isUpstream = isMicrobatchOn && upstreamIds.length > 0;
  const { nameOf } = useUpstreamEvaluations();
  const upstreamNames = isUpstream ? upstreamIds.map((id) => nameOf(id) ?? id) : [];
  const projectId = host.scope().projectId;
  const canEditWithLangy = isMicrobatchOn && host.hasPermission("evaluations:manage");
  // What Langy changed is kept or undone from every tab; it is asked under the query it writes.
  const showsLangy = langy.tab === "query" || langy.stage === "changed";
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
      isBeyondWords={langy.isBeyondWords}
      onRetry={what.retry}
      query={{
        statement: what.statement,
        onChange: what.writeStatement,
        renderInput,
        emptyHint: emptyHintOf(what.level),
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
            onReadVariable={onReadVariable}
            levelSettings={levelSettings}
          />
        ),
      }}
      renderFrame={({ tabs, body }) =>
        renderFrame({
          tabs,
          body: (
            <VStack align="stretch" gap={2}>
              {body}
              {canEditWithLangy && showsLangy && projectId && (
                <EditWithLangy edit={langy} what={what} projectId={projectId} matched={matched} />
              )}
            </VStack>
          ),
        })
      }
    />
  );
}
