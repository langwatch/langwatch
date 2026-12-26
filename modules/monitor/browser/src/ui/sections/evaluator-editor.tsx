/**
 * An evaluator on its own page, new or saved: How to judge on the left, Test it on the right.
 * Both are the online evaluation editor's parts, so they look and work the same in both.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import { UnsavedChangesGuard } from "@langwatch/browser-host/unsaved-changes-guard";
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Badge, Box, Grid, HStack, VStack } from "@langwatch/design-system/primitives";
import type { PiiPriceAnswer } from "@langwatch/monitor-client";
import { History, Play } from "lucide-react";
import { useRef, useState } from "react";

import { scrollToFirstIssue } from "../../behavior/scroll-to-first-issue.ts";
import {
  type EvaluatorForm,
  type SavedEvaluator,
  type SaveEvaluatorInput,
  type SharedQuery,
  useEvaluatorForm,
} from "../../behavior/use-evaluator-form.ts";
import { useEvaluatorTemplates } from "../../behavior/use-evaluator-templates.ts";
import { useEvaluatorVersions } from "../../behavior/use-evaluator-versions.ts";
import { useGatewayGuardrails } from "../../behavior/use-gateway-guardrails.ts";
import { modelPriceOf, useJudgeEstimate } from "../../behavior/use-judge-estimate.ts";
import { useJudgeTestWork } from "../../behavior/use-judge-test-work.ts";
import {
  type PriceConfirmations,
  useKeptPriceConfirmations,
} from "../../behavior/use-kept-price-confirmations.ts";
import { usePiiPriceConfirm } from "../../behavior/use-pii-price-confirm.ts";
import { useUnsavedChanges } from "../../behavior/use-unsaved-changes.ts";
import {
  type AssignedLabel,
  type EvaluatorUse,
  evaluatorUsesOf,
  sharedQueriesOf,
  startsPiiIn,
} from "../../model/evaluator-uses.ts";
import { EVALUATOR_PAGE_ENGINES } from "../../model/evaluator-variables.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import type { SavedMonitor } from "../../model/online-evaluation-edit.ts";
import {
  CONVERSATION_VARIABLE_SOURCES,
  defaultPartsFor,
  printStatement,
  VARIABLE_SOURCES,
} from "../../model/online-evaluation-query-words.ts";
import {
  savedEvaluatorEditorHrefOf,
  type TemplateStart,
} from "../../model/online-evaluation-templates.ts";
import { EvaluatorTemplatePicker } from "../blocks/evaluator-template-picker.tsx";
import { EvaluatorUsedBy } from "../blocks/evaluator-used-by.tsx";
import { SaveEvaluatorDialog } from "../blocks/save-evaluator-dialog.tsx";
import { EditableName } from "../elements/editable-name.tsx";
import { EditorCrumbs } from "../elements/editor-crumbs.tsx";
import { MonitorLink } from "../elements/monitor-link.tsx";
import { SaveIssues } from "../elements/save-issues.tsx";
import { SectionRule } from "../elements/section-rule.tsx";
import { HowToJudgeSection } from "./how-to-judge.tsx";
import { JudgeTestPanel } from "./judge-test-panel.tsx";
import { PiiPriceDialog } from "./pii-price-dialog.tsx";
import { VersionHistoryDialog } from "./version-history-dialog.tsx";

/** What the prompt completes after {{ beside the variables it reads: the fields a query gives. */
const OFFERED_NAMES = [...VARIABLE_SOURCES, ...CONVERSATION_VARIABLE_SOURCES].map(({ key }) => key);

/** One call is priced on the plain query over traces; which rows are tested does not change it. */
const PRICED_STATEMENT = printStatement(defaultPartsFor("trace"), "trace");

/** The queries open under Test it, by online evaluation, as each last reported itself. */
function useSharedQueries() {
  const [queries, setQueries] = useState<Readonly<Record<string, SharedQuery>>>({});
  const report = (query: SharedQuery) =>
    setQueries((held) => {
      const { id } = query.origin.monitor;
      return JSON.stringify(held[id]) === JSON.stringify(query) ? held : { ...held, [id]: query };
    });
  return { queries: Object.values(queries), report };
}

/** What the picked model costs: one call, and a thousand as the model picker says it. */
function useJudgePrice({ projectId, form }: { projectId: string; form: EvaluatorForm }) {
  const estimate = useJudgeEstimate({
    projectId,
    statement: PRICED_STATEMENT,
    parses: true,
    judge: form.judge,
  });
  const { engine } = form.judge;
  if (estimate.status !== "estimated" || estimate.withheld || estimate.engine !== engine) return {};
  return {
    costPerCallUsd: estimate.estimate.costPerCallUsd ?? undefined,
    modelPrice: modelPriceOf({ estimate, engine }),
  };
}

function VersionBadges({
  latest,
  labels,
}: {
  latest: number | null;
  labels: readonly AssignedLabel[];
}) {
  if (latest === null) return null;
  return (
    <HStack gap={1} flexShrink={0} data-testid="evaluator-version">
      <Badge size="sm" variant="subtle">
        v{latest}
      </Badge>
      {labels.map(({ label, version }) => (
        <Badge key={label} size="sm" variant="outline">
          {version === latest ? label : `${label} v${version}`}
        </Badge>
      ))}
    </HStack>
  );
}

function SaveButton({
  form,
  isEdit,
  isWaiting,
  onSave,
}: {
  form: EvaluatorForm;
  isEdit: boolean;
  /** Whether it was pressed and the versions the save dialog names are still being read. */
  isWaiting: boolean;
  onSave: () => void;
}) {
  return (
    <PageLayout.HeaderButton
      primary
      variant="solid"
      colorPalette="orange"
      onClick={onSave}
      loading={form.isSaving || (isWaiting && form.isJudgeChanged)}
      disabled={form.isChecking || (isEdit && !form.hasChanges)}
      data-testid="save-evaluator"
    >
      {isEdit ? "Save changes" : "Save"}
    </PageLayout.HeaderButton>
  );
}

/**
 * The save dialog of a changed judge, once the versions it names were read or could not be. A
 * version that starts PII detection in an evaluation or a gateway guardrail asks for the price
 * before it saves.
 */
function SaveVersion({
  projectId,
  saved,
  monitors,
  gateway,
  form,
  versions,
  uses,
  isAsked,
  onClose,
  onPriceAnswer,
}: {
  projectId: string;
  saved: SavedEvaluator;
  monitors: readonly SavedMonitor[];
  gateway: ReturnType<typeof useGatewayGuardrails>;
  form: EvaluatorForm;
  versions: ReturnType<typeof useEvaluatorVersions>;
  uses: readonly EvaluatorUse[];
  isAsked: boolean;
  onClose: () => void;
  /** The checks a written version got a yes for; undefined when it needed none. */
  onPriceAnswer: (given: PriceConfirmations | undefined) => void;
}) {
  const host = useMonitorHost();
  const piiPrice = usePiiPriceConfirm();
  if (!isAsked || !form.isJudgeChanged || !versions.isRead || !gateway.isRead) return null;

  const onSave = (input: SaveEvaluatorInput) => {
    const isPii = form.judge.engine === "pii";
    const wasPii = saved.judge.engine === "pii";
    const version = {
      evaluatorId: saved.id,
      isPii,
      wasPii,
      movedLabels: input.labels,
      versions: versions.versions,
      labels: versions.labels,
    };
    const starting = startsPiiIn({ ...version, monitors });
    const guarding = startsPiiIn({ ...version, monitors: gateway.guardrails });
    const mayGuard = gateway.isFailed && isPii && !wasPii;
    const save = async ({ confirmsPiiPrice }: PiiPriceAnswer) => {
      if (!(await form.save(input))) return;
      onClose();
      onPriceAnswer(confirmsPiiPrice ? { monitors: starting, guardrails: guarding } : undefined);
    };
    const asksPrice = starting.length > 0 || guarding.length > 0 || mayGuard;
    piiPrice.ask({ isPii: asksPrice, run: (answer) => void save(answer) });
  };

  return (
    <>
      <SaveEvaluatorDialog
        open
        onClose={onClose}
        nextVersion={versions.latest === null ? null : versions.latest + 1}
        isVersionsUnread={versions.isFailed}
        uses={uses}
        labels={versions.labels}
        pendingLabels={form.pendingLabels}
        variables={form.variables}
        editedQueries={Object.fromEntries(
          form.changedQueries.map(({ origin, variables }) => [origin.monitor.id, variables]),
        )}
        canMoveLabels={host.hasPermission("evaluators:deploy")}
        isSaving={form.isSaving}
        onSave={onSave}
      />
      <PiiPriceDialog projectId={projectId} asked={piiPrice} />
    </>
  );
}

/** What a refused Save says over the form. */
function saveMessageOf(form: EvaluatorForm): string | undefined {
  if (!form.hasAttempted || form.canSave) return undefined;
  return form.issues.query ?? "Fix the marked fields to save.";
}

/** History and Use it of a saved evaluator; the templates of a new one. */
function HeaderActions({
  projectId,
  projectSlug,
  evaluatorId,
  onHistory,
}: {
  projectId: string;
  projectSlug: string;
  evaluatorId: string | undefined;
  onHistory: () => void;
}) {
  const templates = useEvaluatorTemplates({ projectId });
  if (evaluatorId === undefined) {
    return (
      <EvaluatorTemplatePicker
        templates={templates.data}
        retry={templates.isError ? () => void templates.refetch() : undefined}
        hrefOf={(id) =>
          `/${projectSlug}/evaluators/new?${new URLSearchParams({ template: id }).toString()}`
        }
      />
    );
  }
  const listHref = `/${projectSlug}/online-evaluations`;
  return (
    <>
      <PageLayout.HeaderButton onClick={onHistory} data-testid="open-history">
        <History size={14} /> History
      </PageLayout.HeaderButton>
      <PageLayout.HeaderButton asChild data-testid="use-evaluator">
        <MonitorLink href={savedEvaluatorEditorHrefOf({ listHref, evaluatorId })}>
          <Play size={14} /> Use it
        </MonitorLink>
      </PageLayout.HeaderButton>
    </>
  );
}

export function EvaluatorEditor({
  projectId,
  projectSlug,
  saved,
  start,
  monitors,
}: {
  projectId: string;
  projectSlug: string;
  /** Absent for a new evaluator. */
  saved?: SavedEvaluator | undefined;
  /** The template a new one opens with, unsaved. */
  start?: TemplateStart | undefined;
  /** The project's online evaluations and guardrails. */
  monitors: readonly SavedMonitor[];
}) {
  const host = useMonitorHost();
  const listHref = `/${projectSlug}/evaluators`;
  const evaluationsHref = `/${projectSlug}/online-evaluations`;
  const isLeavingSaved = useRef(false);
  const formPane = useRef<HTMLDivElement>(null);
  const [isVersionOpen, setIsVersionOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isTestWide, setIsTestWide] = useState(false);
  const versions = useEvaluatorVersions({ projectId, evaluatorId: saved?.id });
  const gateway = useGatewayGuardrails({
    projectId,
    enabled: saved !== undefined,
    onError: (error) => host.failed({ error, fallbackTitle: "Couldn't confirm the price" }),
  });
  const shared = useSharedQueries();
  const test = useJudgeTestWork({ evaluatorId: saved?.id });
  const form = useEvaluatorForm({
    projectId,
    saved,
    start,
    queries: shared.queries,
    onSaved: ({ evaluatorId, isNew, version }) => {
      host.succeeded({ title: version === null ? "Evaluator saved" : `Saved as v${version}` });
      if (!isNew) return;
      test.handTo(evaluatorId);
      isLeavingSaved.current = true;
      host.navigate(`${listHref}/${evaluatorId}`);
    },
    onFailed: (failure) => host.failed(failure),
  });
  const keepPriceAnswer = useKeptPriceConfirmations({
    projectId,
    gateway,
    isSaved: !form.isSaving && form.pendingLabels.length === 0,
  });
  const price = useJudgePrice({ projectId, form });
  const unsaved = useUnsavedChanges({
    written: form.writtenAs,
    persisted: form.persistedAs,
    hasMore: form.pendingLabels.length > 0,
  });
  const uses = saved
    ? evaluatorUsesOf({
        monitors,
        evaluatorId: saved.id,
        labels: versions.labels,
        latest: versions.latest,
      })
    : [];
  const issues = form.hasAttempted ? form.issues.judge : [];
  const canSaveVersion = saved !== undefined && form.isJudgeChanged && form.canSave;

  const onSave = () => {
    if (canSaveVersion) {
      setIsVersionOpen(true);
      return;
    }
    void form.save();
    if (!form.canSave) {
      setIsTestWide(false);
      scrollToFirstIssue(formPane.current);
    }
  };

  return (
    <>
      <UnsavedChangesGuard hasUnsavedChanges={() => unsaved.isChanged && !isLeavingSaved.current} />
      <Box display="contents" {...unsaved.watch}>
        <PageLayout.Header>
          <EditorCrumbs
            links={[
              { href: listHref, label: "Evaluators" },
              ...(saved ? [] : [{ href: `${listHref}/new`, label: "New evaluator" }]),
            ]}
          >
            <Box display="contents" inert={form.isCreating}>
              <EditableName
                name={form.name}
                onChange={form.setName}
                nameError={form.hasAttempted ? form.issues.name : undefined}
                placeholder="Name this evaluator"
              />
            </Box>
            <VersionBadges latest={versions.latest} labels={versions.labels} />
          </EditorCrumbs>
          <HStack gap={1}>
            <HeaderActions
              projectId={projectId}
              projectSlug={projectSlug}
              evaluatorId={saved?.id}
              onHistory={() => setIsHistoryOpen(true)}
            />
            <SaveButton
              form={form}
              isEdit={saved !== undefined}
              isWaiting={isVersionOpen && !(versions.isRead && gateway.isRead)}
              onSave={onSave}
            />
          </HStack>
        </PageLayout.Header>

        <Grid
          flex={1}
          minHeight={0}
          width="full"
          templateColumns={{
            base: "minmax(0, 1fr)",
            lg: isTestWide ? "minmax(0, 1fr)" : "minmax(0, 5fr) minmax(0, 7fr)",
          }}
        >
          <Box
            ref={formPane}
            inert={form.isCreating}
            display={isTestWide ? { base: "block", lg: "none" } : "block"}
            overflowY="auto"
            minHeight={0}
            borderRightWidth={{ base: 0, lg: "1px" }}
            borderBottomWidth={{ base: "1px", lg: 0 }}
            borderColor="border"
            paddingX={4}
            paddingTop={3}
            paddingBottom={24}
          >
            <SaveIssues message={saveMessageOf(form)} />
            <VStack align="stretch" gap={1.5} maxWidth="760px">
              <HowToJudgeSection
                projectId={projectId}
                judge={form.judge}
                onChange={form.setJudge}
                defaultModel={form.defaultModel}
                variables={form.variables}
                issues={issues}
                modelPrice={price.modelPrice}
                standalone={{
                  engines: saved
                    ? EVALUATOR_PAGE_ENGINES.filter((kind) => kind !== "specialised")
                    : EVALUATOR_PAGE_ENGINES,
                  offered: OFFERED_NAMES,
                  onOpenSpecialised: () =>
                    host.openOverlay({ drawer: "evaluatorCategorySelector" }),
                }}
              />
              {uses.length > 0 && (
                <>
                  <SectionRule />
                  <EvaluatorUsedBy uses={uses} listHref={evaluationsHref} />
                </>
              )}
            </VStack>
          </Box>
          <Box overflowY="auto" minHeight={0} bg="bg.subtle" paddingX={5} paddingY={3}>
            <JudgeTestPanel
              projectId={projectId}
              judge={form.judge}
              write={form.write}
              variables={form.variables}
              blockedReason={form.issues.judge[0]?.message}
              evaluations={sharedQueriesOf({ monitors, evaluatorId: saved?.id })}
              start={start}
              held={test}
              changedIds={form.changedQueries.map(({ origin }) => origin.monitor.id)}
              savedQueries={form.savedQueries}
              onQuery={shared.report}
              costPerCallUsd={host.hasPermission("cost:view") ? price.costPerCallUsd : undefined}
              isWide={isTestWide}
              onWideChange={setIsTestWide}
            />
          </Box>
        </Grid>

        {saved && (
          <>
            <SaveVersion
              projectId={projectId}
              saved={saved}
              monitors={monitors}
              gateway={gateway}
              form={form}
              versions={versions}
              uses={uses}
              isAsked={isVersionOpen}
              onClose={() => setIsVersionOpen(false)}
              onPriceAnswer={keepPriceAnswer}
            />
            <VersionHistoryDialog
              open={isHistoryOpen}
              onClose={() => setIsHistoryOpen(false)}
              projectId={projectId}
              evaluatorId={saved.id}
            />
          </>
        )}
      </Box>
    </>
  );
}
