/** What a row is running out of, in words, or when its hour of access ends or ended. */

import { FormattedDate } from "@langwatch/design-system/formatted-date";
import { Text } from "@langwatch/design-system/primitives";
import type { StaffAccessSessionView } from "@langwatch/staff-access-contract";

import { sessionDeadline } from "../../model/approval-view.ts";

export function SessionDeadline({
  session,
  nowMs,
}: {
  session: StaffAccessSessionView;
  nowMs: number;
}) {
  const deadline = sessionDeadline({ session, nowMs });
  if (deadline.kind === "date") return <FormattedDate value={deadline.at} display="relative" />;
  return <Text textStyle="bodySm">{deadline.label}</Text>;
}
