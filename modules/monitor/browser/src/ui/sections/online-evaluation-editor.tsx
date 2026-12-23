/**
 * The online evaluation editor, new or existing: the name and Save in the header; What to
 * evaluate, How to judge and When it runs on the left; Test it on the right; the cost strip
 * with the daily cap at the foot.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { PageLayout } from "@langwatch/design-system/page-layout";
import {
  Box,
  Button,
  Field,
  Flex,
  Grid,
  HStack,
  Input,
  Separator,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { ChevronRight, History } from "lucide-react";
import { useRef, useState } from "react";

import {
  LentFollowUpActions,
  useFollowUpSave,
  useHasLentFollowUpActions,
} from "../../behavior/lent-follow-up.tsx";
import { monitorApi } from "../../behavior/monitor-api.ts";
import {
  useOnlineEvaluationEstimate,
  type CostEstimate,
} from "../../behavior/use-online-evaluation-estimate.ts";
import {
  useOnlineEvaluationForm,
  type OnlineEvaluationForm,
} from "../../behavior/use-online-evaluation-form.ts";
import { useOnlineEvaluationPreview } from "../../behavior/use-online-evaluation-preview.ts";
import { useOnlineEvaluationTest } from "../../behavior/use-online-evaluation-test.ts";
import { usePromptCacheShare } from "../../behavior/use-prompt-cache-share.ts";
import {
  UpstreamEvaluationsProvider,
  useUpstreamEvaluationChoices,
} from "../../behavior/use-upstream-evaluations.ts";
import { useWhatToEvaluate, type WhatToEvaluate } from "../../behavior/use-what-to-evaluate.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { testWindowLineOf } from "../../model/online-evaluation-batch-words.ts";
import { batchLimitNoteOf } from "../../model/online-evaluation-batch.ts";
import type { EditContext, EditOrigin } from "../../model/online-evaluation-edit.ts";
import { hasIssues } from "../../model/online-evaluation-form-issues.ts";
import {
  estimateEngineOf,
  sentenceReadingOf,
  unreadVariablesOf,
} from "../../model/online-evaluation-judge.ts";
import { judgedOnOf } from "../../model/online-evaluation-judged-on.ts";
import {
  conditionsApplyOf,
  hasKeptConditions,
} from "../../model/online-evaluation-preconditions.ts";
import { pricePerThousand } from "../../model/online-evaluation-price.ts";
import type { TemplateStart } from "../../model/online-evaluation-templates.ts";
import { testBlockedReason } from "../../model/online-evaluation-test-gate.ts";
import { CostStrip } from "../blocks/cost-strip.tsx";
import { OnlyWhenConditions } from "../blocks/only-when-conditions.tsx";
import { KeptConditionsTestNote } from "../blocks/own-inputs-note.tsx";
import { SaveVersionDialog } from "../blocks/save-version-dialog.tsx";
import { MonitorLink } from "../elements/monitor-link.tsx";
import { HowToJudgeSection } from "./how-to-judge.tsx";
import { TemplateOriginSection } from "./template-origin.tsx";
import { type ListedRow, TestItPanel, type TestPreview } from "./test-it-panel.tsx";
import { type UsesVersion, VersionHistoryDialog } from "./version-history-dialog.tsx";
import { WhatToEvaluateSection } from "./what-to-evaluate.tsx";
import { WhenItRunsSection } from "./when-it-runs.tsx";

function useVersions({
  projectId,
  evaluatorId,
}: {
  projectId: string;
  evaluatorId: string | undefined;
}) {
  const query = monitorApi.evaluators.listVersions.useQuery(
    { projectId, evaluatorId: evaluatorId ?? "" },
    { enabled: !!evaluatorId },
  );
  const versions = query.data?.versions ?? [];
  const latest = versions.reduce<number | null>(
    (max, row) => (max === null || row.version > max ? row.version : max),
    null,
  );
  const labels = (query.data?.labels ?? []).flatMap((row) =>
    row.version === null ? [] : [{ label: row.label, version: row.version }],
  );
  return { latest, labels, isLoaded: !!query.data };
}

/** The notice a save ends on: the version it wrote, if it wrote one. */
function savedTitleOf({ version }: { version: number | null }): string {
  return version === null ? "Online evaluation saved" : `Saved as v${version}`;
}

/** The code a saved code evaluator runs; Test it runs that version, never unsaved code. */
function savedCodeOf(edit: EditContext | undefined): string | undefined {
  const code = edit?.origin.base.type === "code" ? edit.origin.base.config.code : undefined;
  return typeof code === "string" ? code : undefined;
}

/** The faint line between two sections. */
function SectionRule() {
  return <Separator borderColor="border.muted" marginX={3} />;
}

/**
 * What Test it lists before a run: nothing until the query parses, then the query's matches.
 * Matches already read stay listed when a later read fails; with none, the failure offers Retry.
 */
function previewOf({
  parses,
  traces,
  isError,
  retry,
}: {
  parses: boolean;
  traces: Extract<TestPreview, { status: "ready" }>["traces"] | undefined;
  isError: boolean;
  retry: () => void;
}): TestPreview {
  if (!parses) return { status: "idle" };
  if (traces) return { status: "ready", traces };
  return isError ? { status: "failed", retry } : { status: "loading" };
}

/** The scores a score judge answers with; undefined for any other result or engine. */
function scoreRangeOf(judge: OnlineEvaluationForm["judge"]) {
  const isJudge = judge.engine === "llm_judge" || judge.engine === "decision";
  if (!isJudge || judge.resultType !== "score") return undefined;
  return { min: judge.scoreMin, max: judge.scoreMax };
}

/** How Test it reads a verdict: the failing answers and whether answers are categories. */
function readingOf(judge: OnlineEvaluationForm["judge"]) {
  const isJudge = judge.engine === "llm_judge" || judge.engine === "decision";
  return {
    failOn: isJudge && judge.resultType !== "score" ? judge.failOn : [],
    isCategory: isJudge && judge.resultType === "category",
    isDeterministic: judge.engine === "query",
  };
}

/** Test it for the editor: the run, why it cannot start, and how to start it. */
function useEditorTest({
  projectId,
  edit,
  what,
  form,
}: {
  projectId: string;
  edit: EditContext | undefined;
  what: WhatToEvaluate;
  form: OnlineEvaluationForm;
}) {
  const test = useOnlineEvaluationTest({ projectId });
  const level = what.savedLevel;
  const schedule = what.isBatch ? what.schedule : undefined;
  const parses = what.isConfirmed;
  const preview = useOnlineEvaluationPreview({
    projectId,
    statement: what.statement,
    level,
    schedule,
    ownInputs: form.ownInputs,
    parses,
  });
  const savedCode = savedCodeOf(edit);
  const savedCodeEvaluatorId = savedCode === undefined ? undefined : edit?.origin.evaluatorId;
  const blockedReason = edit?.judgeReadOnlyReason
    ? "Test it runs on judges this editor can read."
    : testBlockedReason({
        isQueryConfirmed: what.isConfirmed,
        hasJudgeIssues: form.issues.judge.length > 0,
        write: form.write,
        savedCodeEvaluatorId,
        isCodeChanged: savedCode !== undefined && savedCode !== form.judge.code,
      });
  const savedCodeVersion = edit?.origin.monitor.evaluator?.version ?? undefined;
  const draft = {
    statement: what.statement,
    write: form.write,
    level,
    schedule,
    mappings: form.ownInputs?.mappings,
    savedCodeEvaluatorId,
    savedCodeVersion,
  };
  const listed = previewOf({
    parses,
    traces: preview.data?.traces,
    isError: preview.isError,
    retry: () => void preview.refetch(),
  });
  const run = test.runFor(draft);
  const runWindow = run.status === "done" ? run.result.window : undefined;
  return {
    run,
    rows: test.rowsOf(draft),
    preview: listed,
    windowLine: testWindowLineOf({
      window: schedule ? (runWindow ?? preview.data?.window) : undefined,
      timeZone: schedule?.timezone ?? "UTC",
    }),
    blockedReason,
    // Listed rows run side by side; a batch is judged as one window, so it runs whole.
    onRun: () =>
      void (!what.isBatch && listed.status === "ready" && listed.traces.length > 0
        ? test.startAll(draft, listed.traces)
        : test.start(draft)),
    onRunOne: (row: ListedRow) => void test.startOne({ ...draft, ...row }),
    draft,
  };
}

function EditorHeader({
  listHref,
  form,
  isEdit,
  nameError,
  onHistory,
  onSave,
}: {
  listHref: string;
  form: OnlineEvaluationForm;
  isEdit: boolean;
  nameError: string | undefined;
  onHistory: () => void;
  onSave: () => void;
}) {
  return (
    <PageLayout.Header>
      <HStack gap={1.5} minWidth={0} flex={1}>
        <Text as="span" textStyle="sm" color="fg.muted" whiteSpace="nowrap">
          <MonitorLink href={listHref}>Online evaluations</MonitorLink>
        </Text>
        <Box color="fg.subtle" flexShrink={0}>
          <ChevronRight size={14} aria-hidden />
        </Box>
        {!isEdit && (
          <>
            <Text as="span" textStyle="md" fontWeight="medium" whiteSpace="nowrap">
              <MonitorLink href={`${listHref}/templates`}>New online evaluation</MonitorLink>
            </Text>
            <Box color="fg.subtle" flexShrink={0}>
              <ChevronRight size={14} aria-hidden />
            </Box>
          </>
        )}
        <Field.Root invalid={!!nameError} width="auto" flex={1} minWidth={0} maxWidth="420px">
          <HStack gap={2} width="full">
            <Input
              size="sm"
              variant="outline"
              borderColor="transparent"
              bg="transparent"
              textStyle="md"
              fontWeight="medium"
              paddingX={2}
              _hover={{ borderColor: "border" }}
              _placeholder={{ color: "fg.subtle", fontWeight: "normal" }}
              aria-label="Name"
              placeholder="Name this evaluation"
              value={form.name}
              onChange={(event) => form.setName(event.target.value)}
              data-testid="evaluation-name"
            />
            {nameError && (
              <Field.ErrorText whiteSpace="nowrap" marginTop={0}>
                {nameError}
              </Field.ErrorText>
            )}
          </HStack>
        </Field.Root>
      </HStack>
      <HStack gap={1}>
        {isEdit && (
          <Button size="sm" variant="ghost" onClick={onHistory} data-testid="open-history">
            <History size={14} /> History
          </Button>
        )}
        <Button
          size="sm"
          colorPalette="orange"
          onClick={onSave}
          loading={form.isSaving}
          data-testid="save-evaluation"
        >
          {isEdit ? "Save changes" : "Save"}
        </Button>
      </HStack>
    </PageLayout.Header>
  );
}

function VersionDialogs({
  projectId,
  origin,
  form,
  nextVersion,
  isVersionOpen,
  onVersionClose,
  isHistoryOpen,
  onHistoryClose,
  uses,
}: {
  projectId: string;
  origin: EditOrigin;
  uses: UsesVersion;
  form: OnlineEvaluationForm;
  nextVersion: number | null;
  isVersionOpen: boolean;
  onVersionClose: () => void;
  isHistoryOpen: boolean;
  onHistoryClose: () => void;
}) {
  const canMoveLabel = useMonitorHost().hasPermission("evaluators:deploy");
  return (
    <>
      <SaveVersionDialog
        open={isVersionOpen}
        onClose={onVersionClose}
        nextVersion={nextVersion}
        label={form.label}
        canMoveLabel={canMoveLabel}
        isSaving={form.isSaving}
        onSave={(input) => {
          void form.save(input).then((ok) => {
            if (ok) onVersionClose();
          });
        }}
      />
      <VersionHistoryDialog
        open={isHistoryOpen}
        onClose={onHistoryClose}
        projectId={projectId}
        evaluatorId={origin.evaluatorId}
        uses={uses}
      />
    </>
  );
}

const ISSUE_LINE = '[role="alert"]:not([data-testid="save-issues"])';
const MARKED_FIELD = '[aria-invalid="true"], [data-invalid]';

/** After a refused Save, centres the first issue line, or the first marked field without one. */
function scrollToFirstIssue(pane: HTMLElement | null): void {
  requestAnimationFrame(() => {
    const target = pane?.querySelector(ISSUE_LINE) ?? pane?.querySelector(MARKED_FIELD);
    target?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  });
}

/** A batch judges every item it matched, so its estimate is never sampled (ADR-261). */
function judgedShareOf({ what, sample }: { what: WhatToEvaluate; sample: number }): number {
  return what.isBatch ? 1 : sample;
}

/** At batch level, what one batch judges as a plural noun; undefined at the other levels. */
function batchItemsOf(what: WhatToEvaluate): string | undefined {
  if (!what.isBatch) return undefined;
  return what.level === "conversation" ? "conversations" : "traces";
}

/** At batch level, the limit note when the estimate matches more a window than a batch judges. */
function batchLimitNoteFor({
  what,
  estimate,
}: {
  what: WhatToEvaluate;
  estimate: CostEstimate;
}): string | undefined {
  const items = batchItemsOf(what);
  if (!items || estimate.status !== "estimated") return undefined;
  return batchLimitNoteOf({
    schedule: what.schedule,
    matchedPerDay: estimate.estimate.matched.perDay,
    items,
  });
}

export function OnlineEvaluationEditor({
  projectId,
  projectSlug,
  edit,
  start,
}: {
  projectId: string;
  projectSlug: string;
  edit?: EditContext | undefined;
  /** The template a new evaluation opens with, unsaved (ADR-265). */
  start?: TemplateStart | undefined;
}) {
  const host = useMonitorHost();
  const canViewCost = host.hasPermission("cost:view");
  const origin = edit?.origin;
  const listHref = `/${projectSlug}/online-evaluations`;
  const what = useWhatToEvaluate({
    projectId,
    initialStatement: origin?.monitor.query ?? start?.statement,
    initialLevel: origin?.monitor.level ?? start?.level,
    initialEndRule: origin?.monitor.endRule,
    initialSchedule: origin?.monitor.schedule,
  });
  const followUps = useFollowUpSave();
  const hasFollowUps = useHasLentFollowUpActions();
  const form = useOnlineEvaluationForm({
    projectId,
    what,
    origin,
    start,
    onSaved: async ({ monitorId, isNew, version }) => {
      // The follow-up actions save after the evaluation, which stays saved if they fail; a new
      // one then opens as saved, so Save again retries the actions and not the evaluation.
      const error = await followUps.run({ monitorId, name: form.name });
      host.succeeded({ title: savedTitleOf({ version }) });
      if (error === undefined) {
        host.navigate(listHref);
        return;
      }
      const title = "Couldn't save the follow-up actions";
      host.failed({ error, fallbackTitle: title, title });
      if (isNew) host.navigate(`${listHref}/${monitorId}/edit`);
    },
    onFailed: (error, fallbackTitle) => host.failed({ error, fallbackTitle }),
    isFollowUpBlocked: hasFollowUps && followUps.isBlocked,
  });
  const estimate = useOnlineEvaluationEstimate({
    projectId,
    statement: what.statement,
    level: what.savedLevel,
    parses: what.isConfirmed,
    engine: edit?.judgeReadOnlyReason ? undefined : estimateEngineOf(form.judge),
    sample: judgedShareOf({ what, sample: form.sample }),
  });
  const test = useEditorTest({ projectId, edit, what, form });
  const versions = useVersions({ projectId, evaluatorId: origin?.evaluatorId });
  const promptCacheShare = usePromptCacheShare({ projectId, monitorId: origin?.monitor.id });
  const [isVersionOpen, setIsVersionOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const issues = form.hasAttempted ? form.issues : { judge: [] };
  const formPane = useRef<HTMLDivElement>(null);
  const upstream = useUpstreamEvaluationChoices({ projectId, monitorId: origin?.monitor.id });

  const onSave = () => {
    // The version dialog opens only on a form that can save; otherwise Save marks what is missing.
    if (origin && form.isJudgeChanged && form.canSave) {
      setIsVersionOpen(true);
      return;
    }
    void form.save();
    if (!form.canSave || hasIssues(form.issues)) scrollToFirstIssue(formPane.current);
  };

  return (
    <UpstreamEvaluationsProvider value={upstream}>
      <EditorHeader
        listHref={listHref}
        form={form}
        isEdit={!!origin}
        nameError={issues.name}
        onHistory={() => setIsHistoryOpen(true)}
        onSave={onSave}
      />

      <Flex direction="column" flex={1} minHeight={0} width="full">
        <Grid
          flex={1}
          minHeight={0}
          templateColumns={{ base: "minmax(0, 1fr)", lg: "minmax(0, 56fr) minmax(0, 44fr)" }}
        >
          <Box
            ref={formPane}
            overflowY="auto"
            minHeight={0}
            borderRightWidth={{ base: 0, lg: "1px" }}
            borderBottomWidth={{ base: "1px", lg: 0 }}
            borderColor="border"
            paddingX={4}
            paddingTop={3}
            paddingBottom={24}
          >
            {form.hasAttempted && (hasIssues(form.issues) || !form.canSave) && (
              <Text
                role="alert"
                textStyle="sm"
                color="fg.error"
                marginX={3}
                marginBottom={2}
                data-testid="save-issues"
              >
                {issues.query ?? "Fix the marked fields to save."}
              </Text>
            )}
            <VStack align="stretch" gap={1.5} maxWidth="760px">
              {start && <TemplateOriginSection projectId={projectId} start={start} what={what} />}
              <WhatToEvaluateSection
                what={what}
                reading={sentenceReadingOf(form.judge)}
                endRuleIssues={form.issues.endRule}
                unreadNames={unreadVariablesOf({ judge: form.judge, variables: form.variables })}
              />
              {hasKeptConditions(form.conditions) && (
                <OnlyWhenConditions
                  conditions={form.conditions.conditions}
                  onChange={form.setConditions}
                  issue={issues.conditions}
                  apply={conditionsApplyOf({ origin, isBatch: what.isBatch })}
                />
              )}
              <SectionRule />
              <HowToJudgeSection
                projectId={projectId}
                judge={form.judge}
                onChange={form.setJudge}
                defaultModel={form.defaultModel}
                variables={form.variables}
                ownInputs={form.ownInputs}
                issues={issues.judge}
                readOnlyReason={edit?.judgeReadOnlyReason}
                isBatch={what.isBatch}
                modelPrice={
                  estimate.status === "estimated" &&
                  estimate.engine === form.judge.engine &&
                  estimate.engine !== "code"
                    ? pricePerThousand(estimate.estimate.costPerCallUsd)
                    : undefined
                }
              />
              <SectionRule />
              <WhenItRunsSection
                sample={form.sample}
                onSampleChange={form.setSample}
                sampleError={issues.sample}
                batchItems={batchItemsOf(what)}
                batchLimitNote={batchLimitNoteFor({ what, estimate })}
                followUps={
                  hasFollowUps ? (
                    <LentFollowUpActions
                      projectId={projectId}
                      monitorId={origin?.monitor.id}
                      registerSave={followUps.register}
                      showIssues={form.hasAttempted}
                      onBlockedChange={followUps.setBlocked}
                      isBatch={what.isBatch}
                      scoreRange={scoreRangeOf(form.judge)}
                    />
                  ) : undefined
                }
              />
            </VStack>
          </Box>
          <Box overflowY="auto" minHeight={0} bg="bg.subtle" paddingX={5} paddingY={3}>
            <TestItPanel
              run={test.run}
              rows={test.rows}
              preview={test.preview}
              windowLine={test.windowLine}
              canViewCost={canViewCost}
              blockedReason={test.blockedReason}
              reading={readingOf(form.judge)}
              judgedOn={judgedOnOf({ judge: form.judge, statement: what.statement })}
              statement={what.statement}
              onRun={test.onRun}
              onRunOne={test.onRunOne}
              backtest={{
                projectId,
                draft: test.draft,
                variables: form.variables,
                blockedReason: test.blockedReason,
                canViewCost,
                monitorId: origin?.monitor.id,
              }}
            />
            <KeptConditionsTestNote conditions={form.conditions} />
          </Box>
        </Grid>
        <CostStrip
          estimate={estimate}
          promptCacheShare={promptCacheShare}
          dailyCap={
            // A deterministic evaluation calls no model, so it has no spend to cap (ADR-247).
            form.judge.engine === "query"
              ? undefined
              : { value: form.dailyCap, onChange: form.setDailyCap, error: issues.dailyCap }
          }
        />
      </Flex>

      {origin && (
        <VersionDialogs
          projectId={projectId}
          origin={origin}
          form={form}
          nextVersion={versions.latest === null ? null : versions.latest + 1}
          isVersionOpen={isVersionOpen}
          onVersionClose={() => setIsVersionOpen(false)}
          isHistoryOpen={isHistoryOpen}
          onHistoryClose={() => setIsHistoryOpen(false)}
          uses={{
            value: form.label,
            onChange: form.setLabel,
            labels: versions.labels,
            latestVersion: versions.latest,
          }}
        />
      )}
    </UpstreamEvaluationsProvider>
  );
}
