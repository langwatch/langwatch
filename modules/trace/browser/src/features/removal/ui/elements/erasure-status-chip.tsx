import { MeterBar } from "@langwatch/design-system/meter-bar";
import { Badge, HStack, Text } from "@langwatch/design-system/primitives";
import { Check } from "lucide-react";

import { type ErasureStatus, STATUS_LABEL } from "../../model/erasure-request-format.ts";

const PALETTE: Record<ErasureStatus, string> = {
  marked: "orange",
  erasing: "blue",
  done: "green",
  failed: "red",
};

/** Marked for deletion, Erasing with its progress, Done, or Failed. */
export function ErasureStatusChip({
  status,
  progressPercent,
}: {
  status: ErasureStatus;
  progressPercent: number;
}) {
  const badge = (
    <Badge colorPalette={PALETTE[status]} variant="subtle" size="sm">
      {status === "done" && <Check size={12} />}
      {STATUS_LABEL[status]}
    </Badge>
  );
  if (status !== "erasing") return badge;
  const percent = Math.round(Math.min(Math.max(progressPercent, 0), 100));
  return (
    <HStack gap={2} align="center">
      {badge}
      <MeterBar fillRatio={percent / 100} fillColor="blue.solid" width="48px" height="4px" />
      <Text textStyle="xs" color="fg.muted">
        {percent}%
      </Text>
    </HStack>
  );
}
