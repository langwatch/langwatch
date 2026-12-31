/**
 * The editor's "How to judge" section: the engine, then its body. LLM judge and Decision model
 * share a prompt and answers; code takes the query's variables; Exact checks holds three checks;
 * Specialised model picks an evaluator. @see online-evaluation-editor-how-to-judge.feature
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
import { allModelOptions } from "@langwatch/model-provider-contract";
import {
  codeForVariables,
  engineTileOf,
  exactCheckMissingOf,
  isExactCheck,
  isMessagesJudge,
  isStarterCode,
  type JudgeDraft,
  type JudgeEngineKind,
  type JudgeIssue,
  type JudgeMessage,
  type JudgePromptMode,
  type SavedEvaluator,
  withMessages,
  withPrompt,
  withPromptMode,
  withQueryColumnFor,
  withResultType,
} from "@langwatch/monitor-contract/draft";
import { PromptTextareaToken } from "@langwatch/prompt-client";
import { useId, useState, type ReactNode } from "react";

import { useDecisionModels } from "../../behavior/use-decision-models.ts";
import type { DefaultJudgeModel } from "../../behavior/use-default-judge-model.ts";
import {
  DATA_PRIVACY_SETTINGS_PATH,
  usePiiModelUnavailability,
  usePiiRedaction,
} from "../../behavior/use-pii-redaction.ts";
import {
  decisionModelRowsOf,
  decisionModelsListedOf,
  HOSTED_DECISION_MODEL,
} from "../../model/decision-models.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import type { OwnInputs } from "../../model/online-evaluation-own-inputs.ts";
import { CodeJudgeBody } from "../blocks/code-judge-body.tsx";
import { type EngineKind, EnginePicker } from "../blocks/engine-picker.tsx";
import { ExactCheckPicker, ExactChecksBody } from "../blocks/exact-checks-body.tsx";
import { JudgeAnswers } from "../blocks/judge-answers.tsx";
import { OwnInputsNote } from "../blocks/own-inputs-note.tsx";
import { PiiJudgeBody } from "../blocks/pii-judge-body.tsx";
import { QueryJudgeBody } from "../blocks/query-judge-body.tsx";
import { ScoreRange } from "../blocks/score-range.tsx";
import { RowField } from "../elements/editor-row.tsx";
import { EditorSection } from "../elements/editor-section.tsx";
import { PromptModeSwitch } from "../elements/prompt-mode-switch.tsx";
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
  const errorId = useId();
  const isLoading = models.status === "loading";
  // LangWatch's own is what a judge starts on, so it shows while the others are read.
  const read = models.status === "ready" ? models.models : [];
  const listed = decisionModelsListedOf({
    models: isLoading ? [HOSTED_DECISION_MODEL] : read,
    saved: judge.decisionModel,
  });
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
              model={judge.decisionModel || (isLoading ? HOSTED_DECISION_MODEL.value : "")}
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
  judge,
  onChange,
  defaultModel,
  error,
  resultType,
  price,
}: {
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  defaultModel: DefaultJudgeModel;
  error?: string | undefined;
  resultType: ReactNode;
  price?: string | undefined;
}) {
  return (
    <RowField label="Model" invalid={!!error}>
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
        {(defaultModel.status === "settled" || defaultModel.status === "none") && (
          <Box {...MODEL_WIDTH}>
            <Lent
              of={ModelSelectorToken}
              props={{
                model: judge.llmModel,
                options: allModelOptions,
                onChange: (model: string) => onChange({ ...judge, llmModel: model }),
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
      {defaultModel.status === "none" && (
        <Text textStyle="xs" color="fg.muted" data-testid="llm-model-none">
          An LLM judge calls a model from your own provider. Add one in Model providers.
        </Text>
      )}
      {error && <Field.ErrorText>{error}</Field.ErrorText>}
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
}: {
  projectId: string;
  evaluatorId: string | undefined;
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
          judge.engine === "llm_judge" && (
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
            value: judge.prompt,
            onChange: (prompt: string) => onChange(withPrompt({ judge, prompt })),
            variables,
            hasError: !!promptError,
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

/** Topic clustering asks nothing: it uses the project's topic clustering models (ADR-262). */
function TopicsBody({ error }: { error?: string | undefined }) {
  if (!error) return null;
  return (
    <Text textStyle="sm" color="fg.error" role="alert" data-testid="topics-error">
      {error}
    </Text>
  );
}

/** The draft with the engine picked, its body seeded from the query where it reads one. */
function withEngine({
  judge,
  engine,
  variables,
}: {
  judge: JudgeDraft;
  engine: JudgeEngineKind;
  variables: readonly string[];
}): JudgeDraft {
  if (engine === "code" && isStarterCode(judge.code)) {
    return { ...judge, engine, code: codeForVariables({ code: judge.code, variables }) };
  }
  if (engine === "query") {
    return { ...judge, engine, query: withQueryColumnFor(judge.query, variables) };
  }
  return { ...judge, engine };
}

/**
 * The engine a tile opens on: Exact checks opens on the check last picked, else on Exact match
 * where the query selects what it compares, and on Text rules where it does not.
 */
function engineOfTile({
  judge,
  tile,
  lastCheck,
  variables,
}: {
  judge: JudgeDraft;
  tile: EngineKind;
  /** The check picked before another tile was. */
  lastCheck: JudgeEngineKind | undefined;
  variables: readonly string[];
}): JudgeEngineKind {
  if (tile !== "exact_checks") return tile;
  if (judge.engine && engineTileOf(judge.engine) === tile) return judge.engine;
  if (judge.ownCode) return judge.ownCode.check;
  if (lastCheck) return lastCheck;
  return variables.includes("expected_output") ? "exact_match" : "text_rules";
}

/** Exact checks: the check picked, then its own form (ADR-247 for Query result). */
function ExactChecks({
  judge,
  onChange,
  variables,
  issues,
  offersQueryResult,
  isMicrobatchEnabled,
  onShowCode,
}: {
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  variables: readonly string[];
  issues: readonly JudgeIssue[];
  offersQueryResult: boolean;
  isMicrobatchEnabled: boolean;
  onShowCode: (() => void) | undefined;
}) {
  const { engine } = judge;
  if (engine !== "query" && !isExactCheck(engine)) return null;
  return (
    <>
      <ExactCheckPicker
        value={engine}
        onChange={(picked) => onChange(withEngine({ judge, engine: picked, variables }))}
        offersQueryResult={offersQueryResult}
        isMicrobatchEnabled={isMicrobatchEnabled}
      />
      {engine === "query" ? (
        <QueryJudgeBody
          judge={judge.query}
          onChange={(query) => onChange({ ...judge, query })}
          variables={variables}
          error={issueOf(issues, "column")}
        />
      ) : (
        <ExactChecksBody
          check={engine}
          checks={judge.exact}
          onChange={(exact) => onChange({ ...judge, exact })}
          error={issueOf(issues, "exact")}
          missing={exactCheckMissingOf({ check: engine, checks: judge.exact, variables })[0]}
          onShowCode={onShowCode}
        />
      )}
    </>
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
  standalone,
}: {
  /** Set where the judge is edited with no query before it, on an evaluator's own page. */
  standalone?:
    | Readonly<{
        engines: readonly EngineKind[];
        /** Names the prompt completes beside the ones it already reads. */
        offered: readonly string[];
        onOpenSpecialised: () => void;
      }>
    | undefined;
  projectId: string;
  /** The saved evaluator a save writes to, whose corrected results become examples. */
  evaluatorId?: string | undefined;
  /** Where the model a new LLM judge starts on stands. */
  defaultModel: DefaultJudgeModel;
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  /** The picked evaluator as it was read again, where Specialised model is an engine here. */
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
  /** The version Specialised model runs of the evaluator picked, where it is an engine here. */
  uses?: UsesVersion | undefined;
  /** What the picked model costs per 1,000 judged traces, once the strip has priced it. */
  modelPrice?: string | undefined;
}) {
  const engineError = issueOf(issues, "engine");
  const host = useMonitorHost();
  const isMicrobatchEnabled = host.isEditorEnabled() === true;
  const [isCodeShown, setCodeShown] = useState(false);
  const [lastCheck, setLastCheck] = useState<JudgeEngineKind | undefined>(undefined);
  const showsCode = judge.engine === "code" || (isCodeShown && isExactCheck(judge.engine));
  return (
    <EditorSection number={standalone ? undefined : 2} title="How to judge" testId="how-to-judge">
      <VStack align="stretch" gap={3}>
        {ownInputs && <OwnInputsNote reads={ownInputs.reads} />}
        <EnginePicker
          value={judge.engine && engineTileOf(judge.engine)}
          isBatch={isBatch}
          engines={standalone?.engines}
          onOpenSpecialised={standalone?.onOpenSpecialised}
          onChange={(tile) => {
            const { engine } = judge;
            if (engine && engineTileOf(engine) === "exact_checks") setLastCheck(engine);
            const opened = engineOfTile({ judge, tile, lastCheck, variables });
            onChange(withEngine({ judge, engine: opened, variables }));
          }}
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
          />
        )}
        <ExactChecks
          judge={judge}
          onChange={onChange}
          variables={variables}
          issues={issues}
          offersQueryResult={!standalone}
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
            projectId={projectId}
            projectSlug={host.scope().projectSlug ?? ""}
            judge={judge}
            variables={variables}
            onChange={onChange}
            onRead={onEvaluatorRead}
            error={issueOf(issues, "saved")}
            note={savedNote}
            uses={uses}
          />
        )}
        {judge.engine === "topics" && <TopicsBody error={engineError} />}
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
          <Text textStyle="xs" color="fg.muted" data-testid="nothing-read">
            Nothing reaches the judge yet. Add a variable in What to evaluate.
          </Text>
        )}
      </VStack>
    </EditorSection>
  );
}
