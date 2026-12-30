import { Menu } from "@langwatch/design-system/menu";

import type { ResultsViewApi } from "../../../behavior/experiments-v3/use-results-view.ts";
import type { ReviewFilter } from "../../../model/experiments-v3/results-view.ts";
import { ChoiceGroup } from "./results-view-choice-group.tsx";

const ANYONE = "anyone";

const CHOICES: { value: ReviewFilter; label: (count: number) => string }[] = [
  { value: "any", label: () => "Any review" },
  { value: "bad", label: (count) => `Marked bad (${count})` },
  { value: "good", label: (count) => `Marked good (${count})` },
  { value: "unreviewed", label: (count) => `Not reviewed (${count})` },
];

/**
 * What people said about the results: a choice of bad, good or not reviewed, and while one is
 * on, whose verdicts count. Nothing shows until someone has left a verdict.
 */
export function ReviewChoices({ api }: { api: ResultsViewApi }) {
  const { view, setView, hasFeedback, reviewers, reviewCounts } = api;
  if (!hasFeedback && view.review === "any") return null;
  return (
    <>
      <ChoiceGroup
        title="Review"
        value={view.review}
        onValueChange={(review) =>
          setView({
            ...view,
            review: review as ReviewFilter,
            reviewerId: review === "any" ? undefined : view.reviewerId,
          })
        }
      >
        {CHOICES.map(({ value, label }) => (
          <Menu.RadioItem key={value} value={value} data-testid={`results-view-review-${value}`}>
            {label(value === "any" ? 0 : reviewCounts[value])}
          </Menu.RadioItem>
        ))}
      </ChoiceGroup>
      {view.review !== "any" && reviewers.length > 0 && (
        <ChoiceGroup
          title="Reviewed by"
          value={view.reviewerId ?? ANYONE}
          onValueChange={(id) => setView({ ...view, reviewerId: id === ANYONE ? undefined : id })}
        >
          <Menu.RadioItem value={ANYONE} data-testid="results-view-reviewer-any">
            Anyone
          </Menu.RadioItem>
          {reviewers.map(({ id, label }) => (
            <Menu.RadioItem key={id} value={id} data-testid={`results-view-reviewer-${id}`}>
              {label}
            </Menu.RadioItem>
          ))}
        </ChoiceGroup>
      )}
    </>
  );
}
