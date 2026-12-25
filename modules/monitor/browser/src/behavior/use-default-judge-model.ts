/**
 * The model a new LLM judge starts on: one this project's providers can answer, never a name
 * written into the editor. @see online-evaluation-editor-how-to-judge.feature
 */
import { defaultChatModelOf } from "@langwatch/model-provider-contract";
import { useState } from "react";

import type { JudgeDraft } from "../model/online-evaluation-judge.ts";
import { monitorApi } from "./monitor-api.ts";

export type DefaultJudgeModel =
  /** The judge has its model, or its engine calls none. */
  | Readonly<{ status: "settled" }>
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "failed"; retry: () => void }>
  /** No provider of the project offers a chat model. */
  | Readonly<{ status: "none" }>;

const SETTLED: DefaultJudgeModel = { status: "settled" };

/** The judge with the project's own default model filled in once it is known. */
export function useJudgeWithModel({
  projectId,
  judge,
  setJudge,
  enabled,
}: {
  projectId: string;
  judge: JudgeDraft;
  setJudge: (judge: JudgeDraft) => void;
  /** Off for a judge this editor cannot edit. */
  enabled: boolean;
}): {
  judge: JudgeDraft;
  defaultModel: DefaultJudgeModel;
  /** The model this filled in by itself, which is no change of the member's. */
  filledModel: string | undefined;
} {
  const [filledModel, setFilledModel] = useState<string | undefined>(undefined);
  const needsModel = enabled && judge.engine === "llm_judge" && judge.llmModel === "";
  const resolved = monitorApi.modelProvider.getResolvedDefault.useQuery(
    { projectId, featureKey: "evaluator.create_default" },
    { enabled: needsModel },
  );
  const providers = monitorApi.modelProvider.listAllForProjectForFrontend.useQuery(
    { projectId },
    { enabled: needsModel },
  );
  if (!needsModel) return { judge, defaultModel: SETTLED, filledModel };
  if (resolved.isError || providers.isError) {
    const retry = () => {
      void resolved.refetch();
      void providers.refetch();
    };
    return { judge, defaultModel: { status: "failed", retry }, filledModel };
  }
  if (resolved.data === undefined || !providers.data) {
    return { judge, defaultModel: { status: "loading" }, filledModel };
  }
  const start = defaultChatModelOf({
    resolved: resolved.data?.model,
    providers: providers.data,
  });
  if (start.status === "none") return { judge, defaultModel: start, filledModel };
  const filled = { ...judge, llmModel: start.model };
  setJudge(filled);
  setFilledModel(start.model);
  return { judge: filled, defaultModel: SETTLED, filledModel: start.model };
}
