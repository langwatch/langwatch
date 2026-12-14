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
  HStack,
  Input,
  Separator,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { ChevronRight, History } from "lucide-react";
import { useState } from "react";

import { monitorApi } from "../../behavior/monitor-api.ts";
import { useOnlineEvaluationEstimate } from "../../behavior/use-online-evaluation-estimate.ts";
import {
  useOnlineEvaluationForm,
  type OnlineEvaluationForm,
} from "../../behavior/use-online-evaluation-form.ts";
import { useOnlineEvaluationTest } from "../../behavior/use-online-evaluation-test.ts";
import { useUpstreamEvaluationChoices } from "../../behavior/use-upstream-evaluations.ts";
import { useWhatToEvaluate, type WhatToEvaluate } from "../../behavior/use-what-to-evaluate.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import type { EditContext, EditOrigin } from "../../model/online-evaluation-edit.ts";
import { hasIssues } from "../../model/online-evaluation-form-issues.ts";
import { estimateEngineOf, sentenceReadingOf } from "../../model/online-evaluation-judge.ts";
import { testBlockedReason } from "../../model/online-evaluation-test-gate.ts";
import { UpstreamEvaluationsProvider } from "../../model/online-evaluation-upstream.ts";
import { CostStrip } from "../blocks/cost-strip.tsx";
import { SaveVersionDialog } from "../blocks/save-version-dialog.tsx";
import { MonitorLink } from "../elements/monitor-link.tsx";
import { HowToJudgeSection } from "./how-to-judge.tsx";
import { TestItPanel } from "./test-it-panel.tsx";
import { VersionHistoryDialog } from "./version-history-dialog.tsx";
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

/** Test it for the editor: the run, why it cannot start, and how to start it. */
/** How Test it reads a verdict: the failing answers and whether answers are categories. */
function readingOf(judge: OnlineEvaluationForm["judge"]) {
  const isJudge = judge.engine === "llm_judge" || judge.engine === "decision";
  return {
    failOn: isJudge && judge.resultType !== "score" ? judge.failOn : [],
    isCategory: isJudge && judge.resultType === "category",
    isDeterministic: judge.engine === "query",
  };
}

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
  const onRun = () =>
    void test.start({
      statement: what.statement,
      write: form.write,
      savedCodeEvaluatorId,
      savedCodeVersion,
    });
  return {
    run: test.runFor({ statement: what.statement, write: form.write }),
    blockedReason,
    onRun,
  };
}

function EditorHeader({
  listHref,
  form,
  isEdit,
  nameError,
  onHistory,
  onCancel,
  onSave,
}: {
  listHref: string;
  form: OnlineEvaluationForm;
  isEdit: boolean;
  nameError: string | undefined;
  onHistory: () => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  return (
    <PageLayout.Header>
      <HStack gap={2} minWidth={0} flex={1}>
        <Text as="span" textStyle="sm" color="fg.muted" whiteSpace="nowrap">
          <MonitorLink href={listHref}>Online evaluations</MonitorLink>
        </Text>
        <ChevronRight size={14} />
        <Field.Root invalid={!!nameError} width="auto" flex={1} maxWidth="420px">
          <Input
            size="sm"
            variant="flushed"
            fontWeight="semibold"
            aria-label="Name"
            placeholder={isEdit ? "Name this evaluation" : "New online evaluation"}
            value={form.name}
            onChange={(event) => form.setName(event.target.value)}
            data-testid="evaluation-name"
          />
          {nameError && <Field.ErrorText>{nameError}</Field.ErrorText>}
        </Field.Root>
      </HStack>
      <HStack gap={2}>
        {isEdit && (
          <Button size="sm" variant="ghost" onClick={onHistory} data-testid="open-history">
            <History size={14} /> History
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          size="sm"
          colorPalette="orange"
          onClick={onSave}
          loading={form.saveState.status === "saving"}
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
}: {
  projectId: string;
  origin: EditOrigin;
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
        isSaving={form.saveState.status === "saving"}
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
      />
    </>
  );
}

export function OnlineEvaluationEditor({
  projectId,
  projectSlug,
  edit,
}: {
  projectId: string;
  projectSlug: string;
  edit?: EditContext | undefined;
}) {
  const host = useMonitorHost();
  const canViewCost = host.hasPermission("cost:view");
  const origin = edit?.origin;
  const listHref = `/${projectSlug}/online-evaluations`;
  const what = useWhatToEvaluate({
    projectId,
    initialStatement: origin?.monitor.query ?? undefined,
  });
  const form = useOnlineEvaluationForm({
    projectId,
    what,
    origin,
    onSaved: ({ version }) => {
      host.succeeded({ title: savedTitleOf({ version }) });
      host.navigate(listHref);
    },
    onFailed: (error, fallbackTitle) => host.failed({ error, fallbackTitle }),
  });
  const estimate = useOnlineEvaluationEstimate({
    projectId,
    statement: what.statement,
    parses: what.isConfirmed,
    engine: edit?.judgeReadOnlyReason ? undefined : estimateEngineOf(form.judge),
    sample: form.sample,
  });
  const test = useEditorTest({ projectId, edit, what, form });
  const versions = useVersions({ projectId, evaluatorId: origin?.evaluatorId });
  const [isVersionOpen, setIsVersionOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const issues = form.hasAttempted ? form.issues : { judge: [] };
  const upstream = useUpstreamEvaluationChoices({ projectId, monitorId: origin?.monitor.id });

  const onSave = () => {
    // The version dialog opens only on a form that can save; otherwise Save marks what is missing.
    if (origin && form.isJudgeChanged && !hasIssues(form.issues)) {
      setIsVersionOpen(true);
      return;
    }
    void form.save();
  };

  return (
    <UpstreamEvaluationsProvider value={upstream}>
      <EditorHeader
        listHref={listHref}
        form={form}
        isEdit={!!origin}
        nameError={issues.name}
        onHistory={() => setIsHistoryOpen(true)}
        onCancel={() => host.navigate(listHref)}
        onSave={onSave}
      />

      <Flex direction="column" flex={1} minHeight={0} width="full">
        <Box flex={1} overflowY="auto" paddingX={6} paddingY={6}>
          {form.hasAttempted && hasIssues(form.issues) && (
            <Text
              role="alert"
              textStyle="sm"
              color="fg.error"
              marginBottom={4}
              data-testid="save-issues"
            >
              {issues.query ?? "Fix the marked fields to save."}
            </Text>
          )}
          <Flex gap={6} align="start" direction={{ base: "column", xl: "row" }}>
            <VStack
              align="stretch"
              gap={6}
              flex={1}
              minWidth={0}
              maxWidth="760px"
              borderWidth="1px"
              borderColor="border"
              borderRadius="lg"
              bg="bg.panel"
              padding={5}
            >
              <WhatToEvaluateSection what={what} reading={sentenceReadingOf(form.judge)} />
              <Separator />
              <HowToJudgeSection
                projectId={projectId}
                judge={form.judge}
                onChange={form.setJudge}
                variables={form.variables}
                issues={issues.judge}
                readOnlyReason={edit?.judgeReadOnlyReason}
              />
              <Separator />
              <WhenItRunsSection
                sample={form.sample}
                onSampleChange={form.setSample}
                sampleError={issues.sample}
                uses={
                  origin && {
                    value: form.label,
                    onChange: form.setLabel,
                    labels: versions.labels,
                    latestVersion: versions.latest,
                  }
                }
              />
            </VStack>
            <Box
              width={{ base: "full", xl: "420px" }}
              flexShrink={0}
              position={{ xl: "sticky" }}
              top={0}
              borderWidth="1px"
              borderColor="border"
              borderRadius="lg"
              bg="bg.panel"
              padding={5}
            >
              <TestItPanel
                run={test.run}
                canViewCost={canViewCost}
                blockedReason={test.blockedReason}
                reading={readingOf(form.judge)}
                onRun={test.onRun}
              />
            </Box>
          </Flex>
        </Box>
        <CostStrip
          estimate={estimate}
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
        />
      )}
    </UpstreamEvaluationsProvider>
  );
}
