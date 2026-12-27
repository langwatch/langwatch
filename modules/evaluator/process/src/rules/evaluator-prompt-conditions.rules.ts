/**
 * Which `{% %}` tags the prompts of saved judges hold, for staff reads (ADR-202). One form is a
 * condition: `{% if name %}...{% else %}...{% endif %}`. Any other tag is another form.
 * Spec: modules/evaluator/specs/evaluator-prompt-conditions.feature
 */
import {
  addPromptTags,
  evaluatorOwnSettingsOf,
  type EvaluatorPromptConditions,
  type EvaluatorPromptTagCounts,
  evaluatorTypeAliasOfVersion,
  judgePromptTagCountsOf,
  noPromptTags,
} from "@langwatch/evaluator-contract";

/** One saved version of an evaluator; the latest is the evaluator's own row. */
export type EvaluatorPromptVersionRow = {
  id: string;
  projectId: string;
  isArchived: boolean;
  isLatest: boolean;
  type: string;
  config: unknown;
  engine: unknown;
};

function tagCountsOfVersion({
  type,
  config,
  engine,
}: EvaluatorPromptVersionRow): EvaluatorPromptTagCounts {
  const alias = evaluatorTypeAliasOfVersion({ type, config, engine });
  const own = evaluatorOwnSettingsOf(config);
  if (alias.kind !== "alias" || own.kind === "none") return noPromptTags();
  return judgePromptTagCountsOf({ evaluatorType: alias.evaluatorType, settings: own.settings });
}

/** Each judge with a tag in its latest or an older version; ids and counts, never the text. */
export function findEvaluatorPromptConditions({
  rows,
}: {
  rows: readonly EvaluatorPromptVersionRow[];
}): EvaluatorPromptConditions[] {
  const byEvaluator = new Map<string, EvaluatorPromptVersionRow[]>();
  for (const row of rows) byEvaluator.set(row.id, [...(byEvaluator.get(row.id) ?? []), row]);
  return [...byEvaluator].flatMap(([evaluatorId, versions]) => {
    const latest = noPromptTags();
    const olderVersions = noPromptTags();
    for (const row of versions) {
      const counts = tagCountsOfVersion(row);
      addPromptTags({
        total: row.isLatest ? latest : olderVersions,
        counts: row.isLatest ? counts : oncePerForm(counts),
      });
    }
    const [first] = versions;
    const hasTags = [latest, olderVersions].some((counts) =>
      Object.values(counts).some((count) => count > 0),
    );
    if (!first || !hasTags) return [];
    const { projectId, isArchived } = first;
    return [{ projectId, evaluatorId, isArchived, latest, olderVersions }];
  });
}

/** One version counts once in each form it holds, however many tags it has. */
function oncePerForm(counts: EvaluatorPromptTagCounts): EvaluatorPromptTagCounts {
  return {
    closedConditions: Math.min(counts.closedConditions, 1),
    unclosedConditions: Math.min(counts.unclosedConditions, 1),
    otherTags: Math.min(counts.otherTags, 1),
  };
}
