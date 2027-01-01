import {
  AGENT_JUDGE_EVALUATOR_TYPE,
  agentEngineOfSettings,
  type EvaluatorJudgeResultType,
  findEvaluatorDefinitions,
} from "@langwatch/evaluator-contract";

/** Which charts a card draws: verdict share, label share, or average score. */
export type EvaluatorCardChart = "verdict" | "label" | "score";

/** One evaluator's cards on the Evaluators tab, a monitor's or one that only has results. */
export type EvaluatorCard = {
  id: string;
  name: string;
  checkType: string;
  enabled: boolean;
  /** A monitor's cards count only its online evaluation's own results. */
  isMonitor: boolean;
  /** A conversation-level monitor's cards count each conversation once, by its latest result. */
  latestPerConversation: boolean;
  chart: EvaluatorCardChart;
};

type Monitor = {
  id: string;
  name: string;
  checkType: string;
  enabled: boolean;
  level?: string;
  /** The settings it runs when it runs no saved evaluator. */
  parameters?: unknown;
  evaluator?: { config?: unknown } | null;
};
type EvaluatorOption = { field: string; label: string };

/** The level a monitor judges whole conversations at, as its results list counts them. */
const CONVERSATION_LEVEL = "thread";

const CATEGORY_CHECK_TYPE = "langevals/llm_category";

const RESULT_CHARTS: Readonly<Record<EvaluatorJudgeResultType, EvaluatorCardChart>> = {
  pass_fail: "verdict",
  score: "score",
  category: "label",
};

/** A monitor's chart follows its evaluator's definition; an agent judge's follows its result. */
function monitorChart({ checkType, evaluator, parameters }: Monitor): EvaluatorCardChart {
  if (checkType === AGENT_JUDGE_EVALUATOR_TYPE) {
    const saved = evaluator?.config as { settings?: unknown } | null | undefined;
    return RESULT_CHARTS[agentEngineOfSettings(saved?.settings ?? parameters).resultType];
  }
  const [definition] = findEvaluatorDefinitions(checkType);
  if (definition?.isGuardrail) return "verdict";
  return checkType === CATEGORY_CHECK_TYPE ? "label" : "score";
}

/**
 * An evaluator that is no monitor draws what its results carry: verdicts, then scores. One with
 * neither draws its labels, including "failed", "succeeded" and no label at all.
 */
function resultsChart({
  id,
  verdictIds,
  scoreIds,
}: {
  id: string;
  verdictIds: ReadonlySet<string>;
  scoreIds: ReadonlySet<string>;
}): EvaluatorCardChart {
  if (verdictIds.has(id)) return "verdict";
  return scoreIds.has(id) ? "score" : "label";
}

/** The `[type] name` the evaluator options are labelled with, as its type and name. */
function typeAndName(option: EvaluatorOption): { checkType: string; name: string } {
  const match = /^\[([^\]]*)\] (.*)$/.exec(option.label);
  return match
    ? { checkType: match[1] ?? "", name: match[2] ?? option.field }
    : {
        checkType: "custom",
        name: option.label || option.field,
      };
}

/**
 * Every evaluator with a card: the monitors, then each evaluator that only has results (an SDK
 * or REST evaluation). A monitor keeps its own name and type. An evaluator that is no monitor
 * draws what its results carry: verdicts first, then its average score, else its labels.
 */
export function evaluatorCardsOf({
  monitors,
  evaluators,
  withVerdicts,
  withScores,
}: {
  monitors: readonly Monitor[];
  evaluators: readonly EvaluatorOption[];
  withVerdicts: readonly EvaluatorOption[];
  withScores: readonly EvaluatorOption[];
}): EvaluatorCard[] {
  const monitorIds = new Set(monitors.map((monitor) => monitor.id));
  const verdictIds = new Set(withVerdicts.map((option) => option.field));
  const scoreIds = new Set(withScores.map((option) => option.field));
  const seen = new Set<string>();
  const resultsOnly = evaluators.flatMap((option): EvaluatorCard[] => {
    if (monitorIds.has(option.field) || seen.has(option.field)) return [];
    seen.add(option.field);
    const chart = resultsChart({ id: option.field, verdictIds, scoreIds });
    return [
      {
        id: option.field,
        ...typeAndName(option),
        enabled: true,
        isMonitor: false,
        latestPerConversation: false,
        chart,
      },
    ];
  });
  return [
    ...monitors.map((monitor) => ({
      id: monitor.id,
      name: monitor.name,
      checkType: monitor.checkType,
      enabled: monitor.enabled,
      isMonitor: true,
      latestPerConversation: monitor.level === CONVERSATION_LEVEL,
      chart: monitorChart(monitor),
    })),
    ...resultsOnly,
  ];
}
