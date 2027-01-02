/**
 * The editor's "How to judge" section: the engine, then its body. LLM judge and Decision model
 * share a prompt and answers; code takes the query's variables; Exact checks holds three checks;
 * Workflow picks an evaluator of the project. @see online-evaluation-editor-how-to-judge.feature
 */
import { Lent } from "@langwatch/browser-host/lent";
import {
  Alert,
  Box,
  Button,
  Field,
  HStack,
  Skeleton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { ProviderModelSelector } from "@langwatch/design-system/provider-model-selector";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import type { EvaluatorJudgeResultType } from "@langwatch/evaluator-contract";
import { ModelSelectorToken } from "@langwatch/model-provider-client";
import { allModelOptions, isLangWatchJudgeModelId } from "@langwatch/model-provider-contract";
import {
  engineTileOf,
  isExactCheck,
  isMessagesJudge,
  isOwnModelJudge,
  type JudgeDraft,
  type JudgeEngineKind,
  type JudgeIssue,
  type JudgeMessage,
  type JudgePromptMode,
  judgePromptText,
  type SavedEvaluator,
  TOPICS_NEED_BATCH,
  withLlmModel,
  withMessages,
  withPrompt,
  withPromptMode,
  withResultType,
} from "@langwatch/monitor-contract/draft";
import { PromptTextareaToken } from "@langwatch/prompt-client";
import { useId, useState, type ReactNode } from "react";

import type { QueryFixes } from "../../behavior/query-fixes.ts";
import { useDecisionModels } from "../../behavior/use-decision-models.ts";
import type { DefaultJudgeModel } from "../../behavior/use-default-judge-model.ts";
import { useEvalsJudgeModel } from "../../behavior/use-evals-judge-model.ts";
import {
  DATA_PRIVACY_SETTINGS_PATH,
  usePiiModelUnavailability,
  usePiiRedaction,
} from "../../behavior/use-pii-redaction.ts";
import { useWorkflowEvaluators } from "../../behavior/use-workflow-evaluators.ts";
import {
  decisionModelRowsOf,
  decisionModelsListedOf,
  EVALS_JUDGE_MODEL,
  LANGWATCH_JUDGE_MODEL,
  LANGWATCH_JUDGE_OFF,
  HOSTED_DECISION_MODEL,
  shownDecisionModelOf,
} from "../../model/decision-models.ts";
import { engineOfTile, withEngine } from "../../model/judge-engine-pick.ts";
import { missingVariablesOf } from "../../model/judge-missing-variables.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { savedTileShownOf, shownTileOf } from "../../model/online-evaluation-evaluator-picker.ts";
import type { OwnInputs } from "../../model/online-evaluation-own-inputs.ts";
import { CodeJudgeBody } from "../blocks/code-judge-body.tsx";
import { type EngineKind, EnginePicker } from "../blocks/engine-picker.tsx";
import { JudgeAnswers } from "../blocks/judge-answers.tsx";
import { OwnInputsNote } from "../blocks/own-inputs-note.tsx";
import { PiiJudgeBody } from "../blocks/pii-judge-body.tsx";
import { ScoreRange } from "../blocks/score-range.tsx";
import { RowField } from "../elements/editor-row.tsx";
import { EditorSection } from "../elements/editor-section.tsx";
import { PromptModeSwitch } from "../elements/prompt-mode-switch.tsx";
import { QueryFixButton } from "../elements/query-fix-button.tsx";
import { ExactChecksJudge } from "./exact-checks-judge.tsx";
import { JudgeExamplesField } from "./judge-examples-field.tsx";
import { SavedEvaluatorJudge } from "./saved-evaluator-judge.tsx";
import type { UsesVersion } from "./version-history-dialog.tsx";

const RESULT_TYPES = [
  { value: "pass_fail", label: "Pass or fail" },
  { value: "score", label: "Score" },
  { value: "category", label: "Category" },
];

function issueOf(issues: readonly JudgeIssue[], field: JudgeIssue["field"]): string | undefined {
  const found = issues.filter((issue) => issue.field === field).map((issue) => issue.message);
  return found.length > 0 ? found.join(" ") : undefined;
}

/** Whether the engine reads only the variables it is given: a prompt judge or code. */
function readsVariables({ engine }: JudgeDraft): boolean {
  return engine === "llm_judge" || engine === "decision" || engine === "code";
}

/** Beside the result type in the narrowest form; its price is never what takes it to a new line. */
const MODEL_WIDTH = { flex: "1 1 260px", minWidth: 0, maxWidth: "460px" } as const;

function DecisionModelField({
  projectId,
  judge,
  onChange,
  error,
  resultType,
  price,
}: {
  projectId: string;
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  error?: string | undefined;
  resultType: ReactNode;
  price?: string | undefined;
}) {
  const models = useDecisionModels({ projectId, enabled: true });
  const isJudgeRouted = useMonitorHost().isJudgeRouted() === true;
  const errorId = useId();
  const isLoading = models.status === "loading";
  // LangWatch's own is what a judge starts on, so it shows while the others are read.
  const read = models.status === "ready" ? models.models : [];
  const listed = decisionModelsListedOf({
    models: isLoading ? [HOSTED_DECISION_MODEL] : read,
    saved: judge.decisionModel,
    isJudgeRouted,
  });
  const shown = shownDecisionModelOf({ saved: judge.decisionModel, isJudgeRouted });
  const detail = judge.decisionModel ? price : undefined;
  return (
    <RowField label="Model" invalid={!!error}>
      {models.status === "failed" && (
        <Alert.Root status="error" size="sm">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>Couldn't load the decision models.</Alert.Title>
          </Alert.Content>
          <Button size="xs" variant="outline" onClick={models.retry}>
            Retry
          </Button>
        </Alert.Root>
      )}
      {models.status === "ready" && listed.length === 0 && (
        <Text textStyle="sm" color="fg.muted" data-testid="no-decision-models">
          No decision model yet. Turn on Instant Evals in the trace search bar, or set one up in
          Model providers.
        </Text>
      )}
      {models.status !== "failed" && listed.length > 0 && (
        <HStack gap={2} flexWrap="wrap">
          <Box {...MODEL_WIDTH}>
            <ProviderModelSelector
              model={shown || (isLoading ? HOSTED_DECISION_MODEL.value : "")}
              query={{ data: decisionModelRowsOf(listed), isLoading: false }}
              onChange={(decisionModel) => onChange({ ...judge, decisionModel })}
              size="sm"
              placeholder="Choose a model"
              detail={detail}
              ariaDescribedBy={error ? errorId : undefined}
            />
          </Box>
          {resultType}
        </HStack>
      )}
      {error && <Field.ErrorText id={errorId}>{error}</Field.ErrorText>}
    </RowField>
  );
}

/** The LLM judge's model, once the project's own default is known. */
function LlmModelField({
  projectId,
  judge,
  onChange,
  defaultModel,
  error,
  resultType,
  price,
}: {
  projectId: string;
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  defaultModel: DefaultJudgeModel;
  error?: string | undefined;
  resultType: ReactNode;
  price?: string | undefined;
}) {
  const offered = useEvalsJudgeModel({ projectId, enabled: true });
  const isJudgeOff = useMonitorHost().isLangWatchJudgeOn() === false;
  // A judge saved on LangWatch's model keeps it in the list where it is not offered any more.
  const isOnJudge = isLangWatchJudgeModelId(judge.llmModel);
  const isOnEvals = isOwnModelJudge(judge) && !isOnJudge;
  const builtInModels = [
    ...(offered.isOffered || isOnEvals ? [EVALS_JUDGE_MODEL] : []),
    ...(offered.isLangWatchJudgeOffered || isOnJudge ? [LANGWATCH_JUDGE_MODEL] : []),
  ];
  const problem = error ?? (isOnJudge && isJudgeOff ? LANGWATCH_JUDGE_OFF : undefined);
  return (
    <RowField label="Model" invalid={!!problem}>
      {defaultModel.status === "loading" && (
        <Skeleton height="32px" width="260px" data-testid="llm-model-loading" />
      )}
      {defaultModel.status === "failed" && (
        <Alert.Root status="error" size="sm" data-testid="llm-model-failed">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>Couldn't load this project's models.</Alert.Title>
          </Alert.Content>
          <Button size="xs" variant="outline" onClick={defaultModel.retry}>
            Retry
          </Button>
        </Alert.Root>
      )}
      <HStack gap={2} flexWrap="wrap">
        {!["loading", "failed"].includes(defaultModel.status) && (
          <Box {...MODEL_WIDTH}>
            <Lent
              of={ModelSelectorToken}
              props={{
                model: judge.llmModel,
                options: allModelOptions,
                builtInModels,
                builtInModelsHeading: "LangWatch",
                onChange: (model: string) => onChange(withLlmModel({ judge, model })),
                size: "sm",
                showConfigureAction: true,
                forFeatureLabel: "the LLM judge",
                detail: price,
                nameFont: "body",
              }}
              fallback={
                <Text textStyle="sm" fontFamily="mono" data-testid="llm-model">
                  {judge.llmModel}
                </Text>
              }
            />
          </Box>
        )}
        {resultType}
      </HStack>
      {defaultModel.status === "no_default" && (
        <Text textStyle="xs" color="fg.muted" data-testid="llm-model-no-default">
          This judge runs on the project's default model, and the project has none it can use. Pick
          a model here, or set a default one in Model providers.
        </Text>
      )}
      {defaultModel.status === "none" && (
        <Text textStyle="xs" color="fg.muted" data-testid="llm-model-none">
          An LLM judge calls a model from your own provider. Add one in Model providers.
        </Text>
      )}
      {problem && <Field.ErrorText>{problem}</Field.ErrorText>}
    </RowField>
  );
}

function promptLabelOf(judge: JudgeDraft): string {
  if (judge.engine === "decision") return "Question";
  return isMessagesJudge(judge) ? "Messages" : "Prompt";
}

function JudgeBody({
  projectId,
  evaluatorId,
  judge,
  onChange,
  variables,
  issues,
  modelPrice,
  defaultModel,
  fixMissing,
}: {
  projectId: string;
  evaluatorId: string | undefined;
  /** What selects the names a prompt reads and the query does not. */
  fixMissing: QueryFixes["missing"] | undefined;
  defaultModel: DefaultJudgeModel;
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  /** The names the prompt completes after {{. */
  variables: readonly string[];
  issues: readonly JudgeIssue[];
  modelPrice?: string | undefined;
}) {
  const promptError = issueOf(issues, "prompt");
  const promptErrorId = useId();
  const mode: JudgePromptMode = isMessagesJudge(judge) ? "messages" : "prompt";
  const resultType = (
    <SegmentedControl
      size="xs"
      aria-label="Result type"
      items={RESULT_TYPES}
      value={judge.resultType}
      onValueChange={({ value }) =>
        onChange(withResultType(judge, (value ?? "pass_fail") as EvaluatorJudgeResultType))
      }
    />
  );
  return (
    <VStack align="stretch" gap={3} data-testid="judge-body">
      {judge.engine === "decision" ? (
        <DecisionModelField
          projectId={projectId}
          judge={judge}
          onChange={onChange}
          error={issueOf(issues, "model")}
          resultType={resultType}
          price={modelPrice}
        />
      ) : (
        <LlmModelField
          projectId={projectId}
          judge={judge}
          onChange={onChange}
          defaultModel={defaultModel}
          error={issueOf(issues, "model")}
          resultType={resultType}
          price={modelPrice}
        />
      )}

      <RowField
        label={promptLabelOf(judge)}
        labelAction={
          judge.engine === "llm_judge" &&
          !isOwnModelJudge(judge) && (
            <PromptModeSwitch
              mode={mode}
              onChange={(next) => onChange(withPromptMode({ judge, mode: next }))}
            />
          )
        }
        invalid={!!promptError}
      >
        <Lent
          of={PromptTextareaToken}
          props={{
            value: judgePromptText(judge),
            onChange: (prompt: string) => onChange(withPrompt({ judge, prompt })),
            variables,
            hasError: !!promptError,
            ...(fixMissing ? { fixMissing } : {}),
            minHeight: "96px",
            "aria-label": "Prompt",
            ...(promptError ? { "aria-describedby": promptErrorId } : {}),
            "data-testid": "judge-prompt",
            ...(mode === "messages"
              ? {
                  messages: {
                    value: judge.messages,
                    onChange: (messages: readonly JudgeMessage[]) =>
                      onChange(withMessages({ judge, messages })),
                  },
                }
              : {}),
          }}
          fallback={<Skeleton height="96px" borderRadius="xl" />}
        />
        {promptError && <Field.ErrorText id={promptErrorId}>{promptError}</Field.ErrorText>}
      </RowField>

      <JudgeExamplesField {...{ projectId, evaluatorId, judge, onChange }} />
      <JudgeAnswers judge={judge} onChange={onChange} error={issueOf(issues, "answers")} />
      <ScoreRange judge={judge} onChange={onChange} error={issueOf(issues, "score")} />
    </VStack>
  );
}

/** PII detection's body, with what the PII model and Data privacy answer for this project. */
function PiiBody({
  projectId,
  judge,
  onChange,
  error,
}: {
  projectId: string;
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  error?: string | undefined;
}) {
  const unavailable = usePiiModelUnavailability({ projectId, enabled: true });
  const redaction = usePiiRedaction({ projectId, enabled: true });
  return (
    <PiiJudgeBody
      pii={judge.pii}
      onChange={(pii) => onChange({ ...judge, pii })}
      error={error}
      unavailable={unavailable}
      redaction={redaction}
      dataPrivacyHref={DATA_PRIVACY_SETTINGS_PATH}
    />
  );
}

/**
 * Topic clustering asks nothing: it uses the project's topic clustering models (ADR-262). Off
 * batch level it cannot run, which it says at once with the way back.
 */
function TopicsBody({ isBatch, query }: { isBatch: boolean; query: QueryFixes | undefined }) {
  if (isBatch) return null;
  return (
    <HStack gap={2} flexWrap="wrap" role="alert" data-testid="topics-error">
      <Text textStyle="sm" color="fg.error">
        {TOPICS_NEED_BATCH}
      </Text>
      <QueryFixButton fix={query && { label: "Switch to batch", onFix: query.switchToBatch }} />
    </HStack>
  );
}

export function HowToJudgeSection({
  projectId,
  evaluatorId,
  judge,
  onChange,
  onEvaluatorRead = () => undefined,
  variables,
  issues,
  savedNote,
  uses,
  modelPrice,
  defaultModel,
  ownInputs,
  isBatch = false,
  query,
  standalone,
}: {
  /** What the section can put right in the query; absent on an evaluator's own page. */
  query?: QueryFixes | undefined;
  /** Set where the judge is edited with no query before it, on an evaluator's own page. */
  standalone?:
    | Readonly<{
        engines: readonly EngineKind[];
        /** Names the prompt completes beside the ones it already reads. */
        offered: readonly string[];
      }>
    | undefined;
  projectId: string;
  /** The saved evaluator a save writes to, whose corrected results become examples. */
  evaluatorId?: string | undefined;
  /** Where the model a new LLM judge starts on stands. */
  defaultModel: DefaultJudgeModel;
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  /** The picked evaluator as it was read again, where the evaluation runs one. */
  onEvaluatorRead?: ((saved: SavedEvaluator) => void) | undefined;
  variables: readonly string[];
  /** What the judge reads while the query of a saved evaluation selects no variable. */
  ownInputs?: OwnInputs | undefined;
  /** Whether the evaluation runs at batch level, where Topic clustering is offered. */
  isBatch?: boolean;
  /** Shown once Save was pressed. */
  issues: readonly JudgeIssue[];
  /** Why the evaluator the evaluation runs is not edited in this form, when it is not. */
  savedNote?: string | undefined;
  /** The version that runs of the evaluator picked, where the evaluation runs one. */
  uses?: UsesVersion | undefined;
  /** What the picked model costs per 1,000 judged traces, once the strip has priced it. */
  modelPrice?: string | undefined;
}) {
  const engineError = issueOf(issues, "engine");
  const host = useMonitorHost();
  const isMicrobatchEnabled = host.isEditorEnabled() === true;
  const [isCodeShown, setCodeShown] = useState(false);
  const [lastCheck, setLastCheck] = useState<JudgeEngineKind | undefined>(undefined);
  const evaluators = useWorkflowEvaluators({
    projectId,
    enabled: standalone === undefined,
    isPicking: judge.engine === "specialised",
  });
  const hasWorkflows = evaluators.isFailed || !!evaluators.workflows?.length;
  const pickTile = (tile: EngineKind, from: JudgeDraft = judge) => {
    const { engine } = from;
    if (engine && engineTileOf(engine) === "exact_checks") setLastCheck(engine);
    const opened = engineOfTile({ judge: from, tile, lastCheck, variables });
    onChange(withEngine({ judge: from, engine: opened, variables }));
  };
  const missing = missingVariablesOf({ judge, variables, level: query?.level ?? "trace" });
  const fix = query?.missing(missing);
  // The bodies that say what they lack in their own error leave its button to the section.
  const showsFix = !!(
    issueOf(issues, "pii") ??
    issueOf(issues, "saved") ??
    issueOf(issues, "code")
  );
  const showsCode = judge.engine === "code" || (isCodeShown && isExactCheck(judge.engine));
  return (
    <EditorSection number={standalone ? undefined : 2} title="How to judge" testId="how-to-judge">
      <VStack align="stretch" gap={3}>
        {ownInputs && <OwnInputsNote reads={ownInputs.reads} />}
        <EnginePicker
          value={shownTileOf(judge)}
          isBatch={isBatch}
          engines={standalone?.engines}
          savedTile={savedTileShownOf({ judge, hasWorkflows })}
          onSwitchToBatch={query?.switchToBatch}
          onChange={(tile) => pickTile(tile)}
        />
        {!judge.engine && (
          <Text
            textStyle="xs"
            color={engineError ? "fg.error" : "fg.muted"}
            textAlign="center"
            borderWidth="1px"
            borderStyle="dashed"
            borderColor={engineError ? "border.error" : "border.emphasized"}
            borderRadius="lg"
            paddingX={4}
            paddingY={5}
            data-testid="engine-empty"
          >
            {engineError ?? "Pick how to judge."}
          </Text>
        )}
        {(judge.engine === "llm_judge" || judge.engine === "decision") && (
          <JudgeBody
            projectId={projectId}
            evaluatorId={evaluatorId}
            judge={judge}
            onChange={onChange}
            variables={[...new Set([...variables, ...(standalone?.offered ?? [])])]}
            issues={issues}
            modelPrice={modelPrice}
            defaultModel={defaultModel}
            fixMissing={query?.missing}
          />
        )}
        <ExactChecksJudge
          projectId={projectId}
          judge={judge}
          onChange={onChange}
          variables={variables}
          columnError={issueOf(issues, "column")}
          error={issueOf(issues, "exact")}
          query={query}
          isMicrobatchEnabled={isMicrobatchEnabled}
          onShowCode={isCodeShown ? undefined : () => setCodeShown(true)}
        />
        {judge.engine === "pii" && (
          <PiiBody
            projectId={projectId}
            judge={judge}
            onChange={onChange}
            error={issueOf(issues, "pii")}
          />
        )}
        {judge.engine === "specialised" && uses && (
          <SavedEvaluatorJudge
            projectSlug={host.scope().projectSlug ?? ""}
            judge={judge}
            evaluators={evaluators}
            onChange={onChange}
            onStartOver={() =>
              pickTile(shownTileOf(judge) ?? "llm_judge", { ...judge, saved: null })
            }
            onRead={onEvaluatorRead}
            error={issueOf(issues, "saved")}
            note={savedNote}
            uses={uses}
          />
        )}
        {judge.engine === "topics" && <TopicsBody isBatch={isBatch} query={query} />}
        {showsCode && (
          <CodeJudgeBody
            judge={judge}
            onChange={onChange}
            variables={variables}
            error={issueOf(issues, "code")}
            hasQuery={standalone === undefined}
            onHide={() => setCodeShown(false)}
          />
        )}
        {!standalone && variables.length === 0 && readsVariables(judge) && (
          <HStack gap={2} flexWrap="wrap">
            <Text textStyle="xs" color="fg.muted" data-testid="nothing-read">
              Nothing reaches the judge yet.
            </Text>
            <QueryFixButton fix={fix} />
          </HStack>
        )}
        {variables.length > 0 && showsFix && <QueryFixButton fix={fix} />}
      </VStack>
    </EditorSection>
  );
}
