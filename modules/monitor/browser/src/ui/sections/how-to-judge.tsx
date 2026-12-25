/**
 * The editor's "How to judge" section: the engine, then its body. LLM judge and Decision model
 * share a prompt and answers; code takes the query's variables; Deterministic reads a column; PII
 * detection picks kinds of personal data. @see online-evaluation-editor-how-to-judge.feature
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
import { PromptTextareaToken } from "@langwatch/prompt-client";
import { CodeBlockEditorToken } from "@langwatch/workflow-client";
import { useId, type ReactNode } from "react";

import { useDecisionModels } from "../../behavior/use-decision-models.ts";
import type { DefaultJudgeModel } from "../../behavior/use-default-judge-model.ts";
import {
  DATA_PRIVACY_SETTINGS_PATH,
  usePiiModelUnavailability,
  usePiiRedaction,
} from "../../behavior/use-pii-redaction.ts";
import { decisionModelRowsOf, decisionModelsListedOf } from "../../model/decision-models.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { codeParametersOf, namesInUseOf } from "../../model/online-evaluation-code-names.ts";
import { withQueryColumnFor } from "../../model/online-evaluation-deterministic.ts";
import {
  codeForVariables,
  isMessagesJudge,
  isStarterCode,
  withMessages,
  withPrompt,
  withPromptMode,
  withResultType,
  type JudgeDraft,
  type JudgeEngineKind,
  type JudgeIssue,
  type JudgeMessage,
  type JudgePromptMode,
} from "../../model/online-evaluation-judge.ts";
import type { OwnInputs } from "../../model/online-evaluation-own-inputs.ts";
import { type EngineKind, EnginePicker } from "../blocks/engine-picker.tsx";
import { JudgeAnswers } from "../blocks/judge-answers.tsx";
import { OwnInputsNote } from "../blocks/own-inputs-note.tsx";
import { PiiJudgeBody } from "../blocks/pii-judge-body.tsx";
import { QueryJudgeBody } from "../blocks/query-judge-body.tsx";
import { ScoreRange } from "../blocks/score-range.tsx";
import { RowField } from "../elements/editor-row.tsx";
import { EditorSection } from "../elements/editor-section.tsx";

const DECISION_TAKES_ONE_PROMPT =
  "A decision model reads one question, so it takes a single prompt.";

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
  const listed =
    models.status === "ready"
      ? decisionModelsListedOf({ models: models.models, saved: judge.decisionModel })
      : [];
  return (
    <RowField label="Model" invalid={!!error}>
      {models.status === "loading" && <Skeleton height="32px" width="260px" />}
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
          This project has no decision model yet. Set one up in Model providers.
        </Text>
      )}
      {models.status === "ready" && listed.length > 0 && (
        <HStack gap={2} flexWrap="wrap">
          <Box flex="1 1 240px" minWidth="200px" maxWidth="320px">
            <ProviderModelSelector
              model={judge.decisionModel}
              query={{ data: decisionModelRowsOf(listed), isLoading: false }}
              onChange={(decisionModel) => onChange({ ...judge, decisionModel })}
              size="sm"
              placeholder="Pick a decision model"
              detail={price}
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
          <Box
            flex="1 1 180px"
            minWidth={defaultModel.status === "none" ? "264px" : "180px"}
            maxWidth="264px"
          >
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

function JudgeBody({
  projectId,
  judge,
  onChange,
  variables,
  issues,
  modelPrice,
  defaultModel,
}: {
  projectId: string;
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

      <RowField label={judge.engine === "decision" ? "Question" : "Prompt"} invalid={!!promptError}>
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
            messages: {
              mode: isMessagesJudge(judge) ? "messages" : "prompt",
              onModeChange: (mode: JudgePromptMode) => onChange(withPromptMode({ judge, mode })),
              value: judge.messages,
              onChange: (messages: readonly JudgeMessage[]) =>
                onChange(withMessages({ judge, messages })),
              ...(judge.engine === "decision" ? { unavailable: DECISION_TAKES_ONE_PROMPT } : {}),
            },
          }}
          fallback={<Skeleton height="96px" borderRadius="xl" />}
        />
        {promptError && <Field.ErrorText id={promptErrorId}>{promptError}</Field.ErrorText>}
      </RowField>

      <JudgeAnswers judge={judge} onChange={onChange} error={issueOf(issues, "answers")} />
      <ScoreRange judge={judge} onChange={onChange} error={issueOf(issues, "score")} />
    </VStack>
  );
}

/** What the code may return; the editor offers them inside `return {...}`. */
const CODE_OUTPUTS = [
  { identifier: "passed", type: "bool" },
  { identifier: "score", type: "float" },
  { identifier: "label", type: "str" },
  { identifier: "details", type: "str" },
];

function CodeBody({
  judge,
  onChange,
  variables,
  error,
  hasQuery,
}: {
  /** Whether a query passes the variables, which the code may then not take. */
  hasQuery: boolean;
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  variables: readonly string[];
  error?: string | undefined;
}) {
  const errorId = useId();
  const parameters = codeParametersOf(judge.code);
  const isInStep =
    parameters.length === variables.length && variables.every((name) => parameters.includes(name));
  const inUse = namesInUseOf({ code: judge.code, variables });
  return (
    <VStack align="stretch" gap={3} data-testid="code-body">
      <RowField label="Code" invalid={!!error}>
        <Box
          width="full"
          aria-describedby={error ? errorId : undefined}
          data-testid="judge-code-field"
        >
          <Lent
            of={CodeBlockEditorToken}
            props={{
              code: judge.code,
              onChange: (code: string) => onChange({ ...judge, code }),
              language: "python",
              inputs: variables.map((identifier) => ({ identifier, type: "str" })),
              outputs: CODE_OUTPUTS,
            }}
            fallback={<Skeleton height="160px" borderRadius="md" />}
          />
        </Box>
        {error && <Field.ErrorText id={errorId}>{error}</Field.ErrorText>}
      </RowField>
      {hasQuery && !isInStep && variables.length > 0 && (
        <Alert.Root status="info" size="sm" data-testid="code-inputs-differ">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>The code does not take the variables from What to evaluate.</Alert.Title>
            <Alert.Description>
              It takes {parameters.join(", ") || "nothing"}; What to evaluate passes{" "}
              {variables.join(", ")}.
              {inUse.length > 0 &&
                ` The code already uses the name ${inUse.join(", ")} for something else. Rename the variable, or change that name in the code.`}
            </Alert.Description>
          </Alert.Content>
          {inUse.length === 0 && (
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                onChange({ ...judge, code: codeForVariables({ code: judge.code, variables }) })
              }
            >
              Take those variables
            </Button>
          )}
        </Alert.Root>
      )}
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
  return (
    <VStack align="stretch" gap={2} data-testid="topics-body">
      <Text textStyle="sm">
        Each window, the conversations it matched are grouped into topics, and each one is labelled
        with its topic. Topics found once keep their names, so one window compares with the next.
      </Text>
      <Text textStyle="xs" color="fg.muted">
        It uses the embeddings and topic models set in Settings, so there is no model to pick here.
      </Text>
      {error && (
        <Text textStyle="sm" color="fg.error" role="alert" data-testid="topics-error">
          {error}
        </Text>
      )}
    </VStack>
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

export function HowToJudgeSection({
  projectId,
  judge,
  onChange,
  variables,
  issues,
  readOnlyReason,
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
  /** Where the model a new LLM judge starts on stands. */
  defaultModel: DefaultJudgeModel;
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  variables: readonly string[];
  /** What the judge reads while the query of a saved evaluation selects no variable. */
  ownInputs?: OwnInputs | undefined;
  /** Whether the evaluation runs at batch level, where Topic clustering is offered. */
  isBatch?: boolean;
  /** Shown once Save was pressed. */
  issues: readonly JudgeIssue[];
  /** Why the saved evaluator cannot be edited here; the section then shows only that. */
  readOnlyReason?: string | undefined;
  /** What the picked model costs per 1,000 judged traces, once the strip has priced it. */
  modelPrice?: string | undefined;
}) {
  const engineError = issueOf(issues, "engine");
  const host = useMonitorHost();
  const isMicrobatchEnabled = host.isEditorEnabled() === true;
  return (
    <EditorSection
      number={standalone ? undefined : 2}
      title="How to judge"
      testId="how-to-judge"
    >
      <VStack align="stretch" gap={3}>
        {ownInputs && <OwnInputsNote reads={ownInputs.reads} />}
        {readOnlyReason ? (
          <Alert.Root status="info" size="sm" data-testid="judge-read-only">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>How to judge cannot be edited here.</Alert.Title>
              <Alert.Description>{readOnlyReason}</Alert.Description>
            </Alert.Content>
          </Alert.Root>
        ) : (
          <>
            <EnginePicker
              value={judge.engine}
              isMicrobatchEnabled={isMicrobatchEnabled}
              isBatch={isBatch}
              engines={standalone?.engines}
              onOpenDrawer={
                standalone?.onOpenSpecialised ??
                (() => host.openOverlay({ drawer: "onlineEvaluation" }))
              }
              onChange={(engine) => onChange(withEngine({ judge, engine, variables }))}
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
                {engineError ?? "Pick how to judge. The body below follows the engine."}
              </Text>
            )}
            {(judge.engine === "llm_judge" || judge.engine === "decision") && (
              <JudgeBody
                projectId={projectId}
                judge={judge}
                onChange={onChange}
                variables={[...new Set([...variables, ...(standalone?.offered ?? [])])]}
                issues={issues}
                modelPrice={modelPrice}
                defaultModel={defaultModel}
              />
            )}
            {judge.engine === "query" && (
              <QueryJudgeBody
                judge={judge.query}
                onChange={(query) => onChange({ ...judge, query })}
                variables={variables}
                error={issueOf(issues, "column")}
              />
            )}
            {judge.engine === "pii" && (
              <PiiBody
                projectId={projectId}
                judge={judge}
                onChange={onChange}
                error={issueOf(issues, "pii")}
              />
            )}
            {judge.engine === "topics" && <TopicsBody error={engineError} />}
            {judge.engine === "code" && (
              <CodeBody
                judge={judge}
                onChange={onChange}
                variables={variables}
                error={issueOf(issues, "code")}
                hasQuery={standalone === undefined}
              />
            )}
            {!standalone && variables.length === 0 && readsVariables(judge) && (
              <Text textStyle="xs" color="fg.muted" data-testid="nothing-read">
                Nothing reaches the judge yet. Add a variable in What to evaluate.
              </Text>
            )}
          </>
        )}
      </VStack>
    </EditorSection>
  );
}
