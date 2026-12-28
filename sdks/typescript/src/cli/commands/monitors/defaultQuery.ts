/**
 * Which query a `monitor create` without one saves: the editor's default, the live application's
 * traffic only, when the evaluator can read it. The older levels keep creating without a query
 * where it cannot, as they always did, and the answer says what that judges.
 */
import type {
  MonitorEndRule,
  MonitorQueryDefaults,
  MonitorsApiService,
} from "@/client-sdk/services/monitors";
import { MonitorsApiError } from "@/client-sdk/services/monitors";
import { isLangWatchHandledError } from "@/internal/api/errors";

import { isConversationLevel } from "./queryFlags";

export interface MonitorScope {
  kind: "application_traffic" | "query" | "every_trace" | "on_demand";
  description: string;
}

export type MonitorQueryPlan =
  | { query?: string; endRule?: MonitorEndRule; scope: MonitorScope }
  | { refused: string; fields: string[] };

const APPLICATION_TRAFFIC: MonitorScope = {
  kind: "application_traffic",
  description:
    "Application traffic only: simulations, experiments and other tests are not judged. Pass --query to choose other traffic.",
};

/** Whether a statement says anything about where a trace came from. */
const namesOrigin = (query: string): boolean => /langwatch\.origin|\bOrigin\b/.test(query);

const scopeOfQuery = (query: string): MonitorScope => ({
  kind: "query",
  description: namesOrigin(query)
    ? "What the query matches."
    : "What the query matches, simulations and tests included. To judge application traffic only, copy the origin condition of the default query: langwatch monitor check-query --level <level>.",
});

const namesOf = (variables: readonly string[]): string =>
  variables.map((name) => `{{${name}}}`).join(", ");

/** Why the default query cannot be used, or undefined when it can. */
const reasonAgainst = (defaults: MonitorQueryDefaults | null): string | undefined => {
  if (!defaults?.isAvailable) {
    return "This project cannot save a query on an online evaluation yet";
  }
  const missing = defaults.evaluator?.missingVariables ?? [];
  if (missing.length === 0) return undefined;
  return `The evaluator reads ${namesOf(missing)}, which the default query does not select`;
};

/** A level that cannot run without a query, and no default to give it. */
const refusedWithoutQuery = ({
  level,
  reason,
  isAvailable,
}: {
  level: string;
  reason: string | undefined;
  isAvailable: boolean;
}): MonitorQueryPlan =>
  isAvailable
    ? {
        refused: `${reason}. Pass --query with a statement that selects them AS those names, and check it with langwatch monitor check-query --level ${level}`,
        fields: ["query"],
      }
    : {
        refused: `${reason}. Use --level trace, or --level thread for a conversation without a query`,
        fields: ["level"],
      };

export const planMonitorQuery = ({
  level,
  executionMode,
  query,
  endRule,
  hasSchedule,
  defaults,
}: {
  level: string | undefined;
  executionMode: string;
  query: string | undefined;
  endRule: MonitorEndRule | undefined;
  hasSchedule: boolean;
  defaults: MonitorQueryDefaults | null;
}): MonitorQueryPlan => {
  const ends = endRule ? { endRule } : {};
  const defaultEnd = isConversationLevel(level) && defaults?.endRule;
  const endsByDefault = endRule || !defaultEnd ? ends : { endRule: defaultEnd };

  if (level === "batch" && !hasSchedule) {
    return {
      refused:
        'A batch runs on a schedule. Pass --schedule with a five-field cron, such as --schedule "0 9 * * 1" for every Monday at 09:00, and --timezone',
      fields: ["schedule"],
    };
  }
  if (query !== undefined) return { query, ...endsByDefault, scope: scopeOfQuery(query) };
  if (executionMode !== "ON_MESSAGE") {
    return {
      ...ends,
      scope: { kind: "on_demand", description: "Runs only when it is called, on what it is sent." },
    };
  }

  const reason = reasonAgainst(defaults);
  if (reason === undefined && defaults) {
    return { query: defaults.query, ...endsByDefault, scope: APPLICATION_TRAFFIC };
  }
  if (level === "conversation" || level === "batch") {
    return refusedWithoutQuery({ level, reason, isAvailable: defaults?.isAvailable === true });
  }
  return {
    ...ends,
    scope: {
      kind: "every_trace",
      description: `Every trace, simulations and tests included. ${reason}.`,
    },
  };
};

/** The status the platform refused with; undefined when the failure is not an answer of its. */
export const refusedStatusOf = (error: unknown): number | undefined => {
  if (isLangWatchHandledError(error)) return error.httpStatus;
  return error instanceof MonitorsApiError ? error.status : undefined;
};

/**
 * The defaults of a level, or null where the server does not answer them: an older LangWatch, or
 * a key that may create but not view. An unknown evaluator and a failing server still throw.
 */
export const fetchDefaults = async (
  service: MonitorsApiService,
  params: { level: string; evaluatorId?: string },
): Promise<MonitorQueryDefaults | null> => {
  try {
    return await service.getDefaults(params);
  } catch (error) {
    const status = refusedStatusOf(error);
    const isUnknownEvaluator =
      isLangWatchHandledError(error) && error.code === "evaluator_not_found";
    if (isUnknownEvaluator || (status !== 403 && status !== 404)) throw error;
    return null;
  }
};
