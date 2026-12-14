/**
 * The editor's "How to judge" section: the engine, then its body. An LLM judge and a decision
 * model share a prompt, a result type and the answers that fail (a decision model adds questions
 * and reasons); code takes the query's variables; Deterministic reads a column of the query.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { Lent } from "@langwatch/browser-host/lent";
import {
  Alert,
  Button,
  Circle,
  Field,
  HStack,
  NativeSelect,
  Skeleton,
  Text,
  Textarea,
  VStack,
} from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import type { EvaluatorJudgeResultType } from "@langwatch/evaluator-contract";
import { ModelSelectorToken } from "@langwatch/model-provider-client";
import { allModelOptions } from "@langwatch/model-provider-contract";
import { useId } from "react";

import { useDecisionModels } from "../../behavior/use-decision-models.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { withQueryColumnFor } from "../../model/online-evaluation-deterministic.ts";
import {
  DEFAULT_CODE,
  withCodeInputs,
  withResultType,
  type JudgeDraft,
  type JudgeEngineKind,
  type JudgeIssue,
} from "../../model/online-evaluation-judge.ts";
import { DecisionQuestions } from "../blocks/decision-asks.tsx";
import { DecisionReasons } from "../blocks/decision-reasons.tsx";
import { EnginePicker } from "../blocks/engine-picker.tsx";
import { JudgeAnswers } from "../blocks/judge-answers.tsx";
import { QueryJudgeBody } from "../blocks/query-judge-body.tsx";
import { ScoreRange } from "../blocks/score-range.tsx";

const RESULT_TYPES = [
  { value: "pass_fail", label: "Pass or fail" },
  { value: "score", label: "Score" },
  { value: "category", label: "Category" },
];

function issueOf(issues: readonly JudgeIssue[], field: JudgeIssue["field"]): string | undefined {
  const found = issues.filter((issue) => issue.field === field).map((issue) => issue.message);
  return found.length > 0 ? found.join(" ") : undefined;
}

function VariablesHint({ variables }: { variables: readonly string[] }) {
  if (variables.length === 0) {
    return <>The query selects no variables yet. Add one in What to evaluate.</>;
  }
  return (
    <>
      Read the query's variables with{" "}
      {variables.map((name, index) => (
        <Text as="span" key={name} fontFamily="mono">
          {index > 0 ? ", " : ""}
          {`{{${name}}}`}
        </Text>
      ))}
      .
    </>
  );
}

function DecisionModelField({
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
  const models = useDecisionModels({ projectId, enabled: true });
  const errorId = useId();
  return (
    <Field.Root invalid={!!error}>
      <Field.Label>Model</Field.Label>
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
      {models.status === "ready" && models.models.length === 0 && (
        <Text textStyle="sm" color="fg.muted" data-testid="no-decision-models">
          This project has no decision model yet. Set one up in Model providers.
        </Text>
      )}
      {models.status === "ready" && models.models.length > 0 && (
        <NativeSelect.Root size="sm" maxWidth="320px">
          <NativeSelect.Field
            aria-label="Decision model"
            aria-describedby={error ? errorId : undefined}
            value={judge.decisionModel}
            onChange={(event) => onChange({ ...judge, decisionModel: event.target.value })}
          >
            <option value="">Pick a decision model</option>
            {models.models.map((model) => (
              <option key={model.value} value={model.value}>
                {model.label}
              </option>
            ))}
            {judge.decisionModel &&
              !models.models.some((model) => model.value === judge.decisionModel) && (
                <option value={judge.decisionModel}>{judge.decisionModel}</option>
              )}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      )}
      {error && <Field.ErrorText id={errorId}>{error}</Field.ErrorText>}
    </Field.Root>
  );
}

function JudgeBody({
  projectId,
  judge,
  onChange,
  variables,
  issues,
}: {
  projectId: string;
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  variables: readonly string[];
  issues: readonly JudgeIssue[];
}) {
  const promptError = issueOf(issues, "prompt");
  const promptErrorId = useId();
  return (
    <VStack align="stretch" gap={4} data-testid="judge-body">
      {judge.engine === "decision" ? (
        <DecisionModelField
          projectId={projectId}
          judge={judge}
          onChange={onChange}
          error={issueOf(issues, "model")}
        />
      ) : (
        <Field.Root>
          <Field.Label>Model</Field.Label>
          <Lent
            of={ModelSelectorToken}
            props={{
              model: judge.llmModel,
              options: allModelOptions,
              onChange: (model: string) => onChange({ ...judge, llmModel: model }),
              size: "md",
              showConfigureAction: true,
              forFeatureLabel: "the LLM judge",
            }}
            fallback={
              <Text textStyle="sm" fontFamily="mono" data-testid="llm-model">
                {judge.llmModel}
              </Text>
            }
          />
        </Field.Root>
      )}

      <Field.Root>
        <Field.Label>Result type</Field.Label>
        <SegmentedControl
          size="sm"
          aria-label="Result type"
          items={RESULT_TYPES}
          value={judge.resultType}
          onValueChange={({ value }) =>
            onChange(withResultType(judge, (value ?? "pass_fail") as EvaluatorJudgeResultType))
          }
        />
      </Field.Root>

      <Field.Root invalid={!!promptError}>
        <Field.Label>{judge.engine === "decision" ? "Question" : "Prompt"}</Field.Label>
        <Textarea
          rows={5}
          autoresize
          fontFamily="mono"
          textStyle="sm"
          aria-label="Prompt"
          aria-describedby={promptError ? promptErrorId : undefined}
          value={judge.prompt}
          onChange={(event) => onChange({ ...judge, prompt: event.target.value })}
          data-testid="judge-prompt"
        />
        {promptError ? (
          <Field.ErrorText id={promptErrorId}>{promptError}</Field.ErrorText>
        ) : (
          <Field.HelperText>
            <VariablesHint variables={variables} />
          </Field.HelperText>
        )}
      </Field.Root>

      <JudgeAnswers judge={judge} onChange={onChange} error={issueOf(issues, "answers")} />
      <ScoreRange judge={judge} onChange={onChange} error={issueOf(issues, "score")} />

      {judge.engine === "decision" && (
        <>
          <DecisionQuestions
            judge={judge}
            onChange={onChange}
            error={issueOf(issues, "questions")}
          />
          <DecisionReasons judge={judge} onChange={onChange} error={issueOf(issues, "reasons")} />
        </>
      )}
    </VStack>
  );
}

/** The parameters the code's entry line takes, read back from the code. */
function codeParametersOf(code: string): string[] {
  const line = /def __call__\(([\s\S]*?)\)/.exec(code)?.[1] ?? "";
  return line
    .split(",")
    .map((part) => part.trim().split(/[:=\s]/)[0] ?? "")
    .filter((name) => name.length > 0 && name !== "self");
}

function CodeBody({
  judge,
  onChange,
  variables,
  error,
}: {
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  variables: readonly string[];
  error?: string | undefined;
}) {
  const errorId = useId();
  const parameters = codeParametersOf(judge.code);
  const isInStep =
    parameters.length === variables.length && variables.every((name) => parameters.includes(name));
  return (
    <VStack align="stretch" gap={3} data-testid="code-body">
      <Field.Root invalid={!!error}>
        <Field.Label>Python code</Field.Label>
        <Textarea
          rows={10}
          autoresize
          fontFamily="mono"
          textStyle="sm"
          spellCheck={false}
          aria-label="Code"
          aria-describedby={error ? errorId : undefined}
          value={judge.code}
          onChange={(event) => onChange({ ...judge, code: event.target.value })}
          data-testid="judge-code"
        />
        {error ? (
          <Field.ErrorText id={errorId}>{error}</Field.ErrorText>
        ) : (
          <Field.HelperText>
            The code's __call__ takes the query's variables by name and returns any of passed,
            score, label and details. <VariablesHint variables={variables} />
          </Field.HelperText>
        )}
      </Field.Root>
      {!isInStep && variables.length > 0 && (
        <Alert.Root status="info" size="sm" data-testid="code-inputs-differ">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>The code does not take the query's variables.</Alert.Title>
            <Alert.Description>
              It takes {parameters.join(", ") || "nothing"}; the query selects{" "}
              {variables.join(", ")}.
            </Alert.Description>
          </Alert.Content>
          <Button
            size="xs"
            variant="outline"
            onClick={() => onChange({ ...judge, code: withCodeInputs(judge.code, variables) })}
          >
            Take the query's variables
          </Button>
        </Alert.Root>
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
  if (engine === "code" && judge.code === DEFAULT_CODE) {
    return { ...judge, engine, code: withCodeInputs(DEFAULT_CODE, variables) };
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
}: {
  projectId: string;
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  variables: readonly string[];
  /** Shown once Save was pressed. */
  issues: readonly JudgeIssue[];
  /** Why the saved evaluator cannot be edited here; the section then shows only that. */
  readOnlyReason?: string | undefined;
}) {
  const engineError = issueOf(issues, "engine");
  const isMicrobatchEnabled = useMonitorHost().isMicrobatchEnabled() === true;
  return (
    <VStack align="stretch" gap={4} data-testid="how-to-judge">
      <HStack gap={2}>
        <Circle size="22px" bg="bg.muted" color="fg.muted" textStyle="xs" fontWeight="semibold">
          2
        </Circle>
        <Text as="h2" textStyle="md" fontWeight="semibold">
          How to judge
        </Text>
      </HStack>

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
            onChange={(engine) => onChange(withEngine({ judge, engine, variables }))}
          />
          {!judge.engine && (
            <Text
              textStyle="sm"
              color={engineError ? "fg.error" : "fg.muted"}
              textAlign="center"
              borderWidth="1px"
              borderStyle="dashed"
              borderRadius="md"
              padding={5}
              data-testid="engine-empty"
            >
              {engineError ?? "Pick how to judge. The fields below follow the engine."}
            </Text>
          )}
          {(judge.engine === "llm_judge" || judge.engine === "decision") && (
            <JudgeBody
              projectId={projectId}
              judge={judge}
              onChange={onChange}
              variables={variables}
              issues={issues}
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
          {judge.engine === "code" && (
            <CodeBody
              judge={judge}
              onChange={onChange}
              variables={variables}
              error={issueOf(issues, "code")}
            />
          )}
        </>
      )}
    </VStack>
  );
}
