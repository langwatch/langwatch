/**
 * In place of a widget's chart, where a query of it reads the board's saved Data from and the
 * reader can't: the whole widget is refused, so no part of it reads as all of it (ADR-004).
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { Center, Text } from "@langwatch/design-system/primitives";

import type { RefusedReading } from "../../model/widget-refusal.ts";

const REFUSED_WORDS: Readonly<Record<RefusedReading["kind"], string>> = {
  unreadable:
    "This widget uses someone else's coding agents, which only they can read, so none of it is shown.",
  failed: "What you can read could not be checked, so none of this widget is shown.",
  "no-coding-agents":
    "This widget uses your coding agents, and you have none in this organization yet.",
  "no-readable-data":
    "This widget uses every project you can see, and you have no data you can read yet.",
};

export function WidgetDataRefused({ kind }: { kind: RefusedReading["kind"] }) {
  return (
    <Center height="full" padding={3} data-testid="widget-data-refused">
      <Text textStyle="bodySm" color="fg.muted" textAlign="center" maxWidth="48ch">
        {REFUSED_WORDS[kind]}
      </Text>
    </Center>
  );
}
