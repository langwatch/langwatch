/**
 * In place of the charts, on a board whose saved Data from is a combined project, which has no
 * data of its own. No screen picks a Data from (ADR-004), so it says what to do instead.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { Banner } from "@langwatch/design-system/banner";

export function BoardDataAggregate({ name }: { name: string }) {
  return (
    <Banner status="error" title="This dashboard can't show a combined project">
      {`It reads ${name}, which combines several projects. Open one of them and make a new dashboard there.`}
    </Banner>
  );
}
