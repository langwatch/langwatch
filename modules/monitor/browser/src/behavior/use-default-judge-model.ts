/**
 * The model a new judge starts on: for an LLM judge one this project's providers can answer, for
 * a Decision model LangWatch's own. @see online-evaluation-editor-how-to-judge.feature
 */
import { defaultChatModelOf, expandLatestAlias } from "@langwatch/model-provider-contract";
import { type JudgeDraft, needsModel, withModel } from "@langwatch/monitor-contract/draft";
import { useState } from "react";

import { EVALS_JUDGE_MODEL, LANGWATCH_JUDGE_MODEL } from "../model/decision-models.ts";
import { templateDecisionModelOf } from "../model/online-evaluation-templates.ts";
import { monitorApi } from "./monitor-api.ts";
import { type DecisionModels, useDecisionModels } from "./use-decision-models.ts";
import { useEvalsJudgeModel } from "./use-evals-judge-model.ts";

export type DefaultJudgeModel =
  /** The judge has its model, or its engine calls none. */
  | Readonly<{ status: "settled" }>
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "failed"; retry: () => void }>
  /** No provider of the project offers a chat model. */
  | Readonly<{ status: "none" }>
  /** The judge is on the project's default model, and no provider offers one. */
  | Readonly<{ status: "no_default" }>;

const SETTLED: DefaultJudgeModel = { status: "settled" };

/** What a Decision model judge starts on; nothing where the project has none to start on. */
function decisionStartOf(models: DecisionModels): string | undefined {
  if (models.status !== "ready") return undefined;
  if (models.models.length === 0 && !models.isHostedUnread) return undefined;
  return templateDecisionModelOf(models.models) || undefined;
}

/** The model for a judge that has none, once it is known. */
export function useDefaultJudgeModel({
  projectId,
  judge,
  enabled,
}: {
  projectId: string;
  judge: JudgeDraft;
  /** Off for a judge this editor cannot edit. */
  enabled: boolean;
}): {
  defaultModel: DefaultJudgeModel;
  /** The model to fill in; undefined when the judge needs none or none is known. */
  model?: string;
} {
  const isEmpty = enabled && needsModel(judge);
  const isLlm = isEmpty && judge.engine === "llm_judge";
  const decisionModels = useDecisionModels({ projectId, enabled: isEmpty && !isLlm });
  const evals = useEvalsJudgeModel({ projectId, enabled: isLlm });
  const resolved = monitorApi.modelProvider.getResolvedDefault.useQuery(
    { projectId, featureKey: "evaluator.create_default" },
    { enabled: isLlm },
  );
  const providers = monitorApi.modelProvider.listAllForProjectForFrontend.useQuery(
    { projectId },
    { enabled: isLlm },
  );
  if (!isLlm) {
    const model = isEmpty ? decisionStartOf(decisionModels) : undefined;
    return { defaultModel: SETTLED, ...(model ? { model } : {}) };
  }
  if (resolved.isError || providers.isError) {
    const retry = () => {
      void resolved.refetch();
      void providers.refetch();
    };
    return { defaultModel: { status: "failed", retry } };
  }
  if (resolved.data === undefined || !providers.data) {
    return { defaultModel: { status: "loading" } };
  }
  const start = defaultChatModelOf({
    resolved: resolved.data?.model,
    providers: providers.data,
  });
  if (judge.isOnProjectModel && !isProjectDefault({ start, resolved: resolved.data?.model })) {
    return { defaultModel: { status: "no_default" } };
  }
  return start.status === "none"
    ? startWithoutProviderOf(evals)
    : { defaultModel: SETTLED, model: start.model };
}

/**
 * Whether the model to start on is the project's default itself. A judge on that default names no
 * model, so another provider's would not be the one that answers.
 */
function isProjectDefault({
  start,
  resolved,
}: {
  start: ReturnType<typeof defaultChatModelOf>;
  resolved: string | undefined;
}): boolean {
  if (start.status === "none" || resolved === undefined) return false;
  return start.model === expandLatestAlias(resolved);
}

/** With no provider of its own, the project still has LangWatch's own models where offered. */
function startWithoutProviderOf(evals: ReturnType<typeof useEvalsJudgeModel>): {
  defaultModel: DefaultJudgeModel;
  model?: string;
} {
  if (evals.isOffered) return { defaultModel: SETTLED, model: EVALS_JUDGE_MODEL.value };
  if (evals.isLoading) return { defaultModel: { status: "loading" } };
  if (evals.isLangWatchJudgeOffered) {
    return { defaultModel: SETTLED, model: LANGWATCH_JUDGE_MODEL.value };
  }
  return { defaultModel: { status: "none" } };
}

/** A judge its caller holds, with that model filled in. */
export function useJudgeWithModel({
  projectId,
  judge,
  setJudge,
}: {
  projectId: string;
  judge: JudgeDraft;
  setJudge: (judge: JudgeDraft) => void;
}): {
  judge: JudgeDraft;
  defaultModel: DefaultJudgeModel;
  /** The model this filled in by itself, which is no change of the member's. */
  filledModel: string | undefined;
} {
  const [filledModel, setFilledModel] = useState<string | undefined>(undefined);
  const { defaultModel, model } = useDefaultJudgeModel({ projectId, judge, enabled: true });
  if (model === undefined) return { judge, defaultModel, filledModel };
  const filled = withModel({ judge, model });
  setJudge(filled);
  setFilledModel(model);
  return { judge: filled, defaultModel, filledModel: model };
}
