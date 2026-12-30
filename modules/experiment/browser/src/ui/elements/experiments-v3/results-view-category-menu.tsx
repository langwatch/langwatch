import { Menu } from "@langwatch/design-system/menu";

import type { ResultsViewApi } from "../../../behavior/experiments-v3/use-results-view.ts";
import {
  categoriesOf,
  categoryKey,
  NO_CATEGORY_KEY,
} from "../../../model/experiments-v3/results-view-review.ts";

/**
 * The categories people put on the results: one or more of the ones used in this experiment, or
 * the results with none. Nothing shows until a category has been used.
 */
export function CategoryChoices({ api }: { api: ResultsViewApi }) {
  const { view, setView, categories, categoryCounts } = api;
  if (categories.length === 0 && view.categories.length === 0 && !view.noCategory) return null;
  // A chosen category stays offered if the list no longer holds it, so it can be unticked.
  const offered = categoriesOf([...categories, ...view.categories]);
  const isChosen = (category: string) =>
    view.categories.some((chosen) => categoryKey(chosen) === categoryKey(category));
  const toggle = (category: string) =>
    setView({
      ...view,
      categories: isChosen(category)
        ? view.categories.filter((chosen) => categoryKey(chosen) !== categoryKey(category))
        : [...view.categories, category],
    });
  return (
    <Menu.ItemGroup title="Category">
      {offered.map((category) => (
        <Menu.CheckboxItem
          key={categoryKey(category)}
          value={`category:${categoryKey(category)}`}
          checked={isChosen(category)}
          closeOnSelect={false}
          // Greyed, not disabled, while it would show no row: other filters can leave it at 0 too.
          color={(categoryCounts[categoryKey(category)] ?? 0) === 0 ? "fg.muted" : undefined}
          data-empty={(categoryCounts[categoryKey(category)] ?? 0) === 0}
          onCheckedChange={() => toggle(category)}
          data-testid={`results-view-category-${categoryKey(category)}`}
        >
          {`${category} (${categoryCounts[categoryKey(category)] ?? 0})`}
        </Menu.CheckboxItem>
      ))}
      <Menu.CheckboxItem
        value="none:no-category"
        checked={view.noCategory}
        closeOnSelect={false}
        onCheckedChange={() => setView({ ...view, noCategory: !view.noCategory })}
        data-testid="results-view-category-none"
      >
        {`No category (${categoryCounts[NO_CATEGORY_KEY] ?? 0})`}
      </Menu.CheckboxItem>
    </Menu.ItemGroup>
  );
}
