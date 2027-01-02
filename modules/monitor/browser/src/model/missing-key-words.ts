/**
 * What a switched-off check says when it cannot check anything without a key nobody set up.
 * Spec: modules/monitor/specs/monitor-missing-key-notice.feature
 */
import { readRetiredEvaluator, type RetiredEvaluatorReading } from "@langwatch/evaluator-contract";

type NeededService = NonNullable<
  Extract<RetiredEvaluatorReading, { kind: "retired" }>["neededService"]
>;

/** What the words are read from: a row of the list, or the evaluation its page shows. */
export type MissingKeyCheck = Readonly<{
  checkType: string;
  enabled: boolean;
  autoPausedReason?: string | null | undefined;
  executionMode: string;
  evaluator?: Readonly<{ type: string; config: unknown }> | null | undefined;
}>;

/** The outside service a check that is off needs; undefined when it is on or needs none. */
export function serviceNeededWhenOff(check: MissingKeyCheck): NeededService | undefined {
  // One that paused itself already says why.
  if (check.enabled || check.autoPausedReason) return undefined;
  const evaluatorType = evaluatorTypeOf(check);
  if (!evaluatorType) return undefined;
  const read = readRetiredEvaluator({ evaluatorType, settings: {} });
  return read.kind === "retired" ? read.neededService : undefined;
}

/** Why it checks nothing, and what to do about it: a sentence each. */
export type MissingKeyWords = Readonly<{ why: string; fix: string }>;

// The browser cannot see the server's own key, so those words claim nothing about it.
export function missingKeyWordsOf({
  service,
  executionMode,
  isSaaS,
}: {
  service: NeededService;
  executionMode: string;
  isSaaS: boolean;
}): MissingKeyWords {
  const instead =
    executionMode === "AS_GUARDRAIL"
      ? "set up a new guardrail that uses a model"
      : "edit it to judge with a model instead";
  if (service === "azure_safety") {
    return {
      why: "This check needs an Azure Safety key to check anything, and this project has none.",
      fix: `Add the key in Settings > Model Providers and turn the check on, or ${instead}.`,
    };
  }
  if (isSaaS) {
    return {
      why: "This check never checked anything: OpenAI Moderation was never set up on LangWatch Cloud.",
      fix: `To keep checking for this, ${instead}.`,
    };
  }
  return {
    why: "This check only works when your LangWatch server has an OpenAI key (OPENAI_API_KEY).",
    fix: `Make sure the key is set and turn the check on, or ${instead}.`,
  };
}

function evaluatorTypeOf({ checkType, evaluator }: MissingKeyCheck): string | undefined {
  if (!evaluator) return checkType;
  const { type, config } = evaluator;
  if (type !== "evaluator" || typeof config !== "object" || config === null) return undefined;
  if (!("evaluatorType" in config) || typeof config.evaluatorType !== "string") return undefined;
  return config.evaluatorType;
}
