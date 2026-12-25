import { Box, Text, VisuallyHidden } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { modelShutdownNoticeOf } from "@langwatch/model-provider-contract";
import { CalendarClock } from "lucide-react";

/** Marks a model that shuts down within 30 days, where there is no room for the sentence. */
export function ModelShutdownMark({ model }: { model: string }) {
  const notice = modelShutdownNoticeOf({ modelId: model });
  if (!notice.isDue) return null;

  return (
    <Tooltip content={notice.sentence} positioning={{ placement: "top" }} showArrow>
      <Box color="orange.fg" flexShrink={0} data-testid="model-shutdown-mark">
        <CalendarClock size={14} aria-hidden />
        <VisuallyHidden>{notice.mark}</VisuallyHidden>
      </Box>
    </Tooltip>
  );
}

/** Says when a model that still answers shuts down, once that is 30 days away or less. */
export function ModelShutdownSentence({ model }: { model: string }) {
  const notice = modelShutdownNoticeOf({ modelId: model });
  if (!notice.isDue) return null;

  return (
    <Text textStyle="xs" color="orange.fg" data-testid="model-shutdown-sentence">
      {notice.sentence}
    </Text>
  );
}
