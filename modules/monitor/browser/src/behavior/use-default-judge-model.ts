/**
 * The model a new LLM judge starts on: one this project's providers can answer, never a name
 * written into the editor. @see online-evaluation-editor-how-to-judge.feature
 */
import { defaultChatModelOf, expandLatestAlias } from "@langwatch/model-provider-contract";
import type { JudgeDraft } from "@langwatch/monitor-contract/draft";
import { useState } from "react";

import { monitorApi } from "./monitor-api.ts";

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

/** The project's own default model for an LLM judge that has none, once it is known. */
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
  const needsModel = enabled && judge.engine === "llm_judge" && judge.llmModel === "";
  const resolved = monitorApi.modelProvider.getResolvedDefault.useQuery(
    { projectId, featureKey: "evaluator.create_default" },
    { enabled: needsModel },
  );
  const providers = monitorApi.modelProvider.listAllForProjectForFrontend.useQuery(
    { projectId },
    { enabled: needsModel },
  );
  if (!needsModel) return { defaultModel: SETTLED };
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
  // Such a judge names no model, so another provider's would not be the one that answers.
  const answers = resolved.data ? expandLatestAlias(resolved.data.model) : undefined;
  if (judge.isOnProjectModel && (start.status === "none" || start.model !== answers)) {
    return { defaultModel: { status: "no_default" } };
  }
  if (start.status === "none") return { defaultModel: start };
  return { defaultModel: SETTLED, model: start.model };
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
  const filled = { ...judge, llmModel: model };
  setJudge(filled);
  setFilledModel(model);
  return { judge: filled, defaultModel, filledModel: model };
}
