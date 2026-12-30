import { Button, HStack, Text } from "@langwatch/design-system/primitives";

import { useResultFeedbackHandle } from "../../../behavior/result-feedback-context.ts";

/**
 * Said above a table when its verdicts could not be read, so a missing rating is not taken for
 * none. Verdicts already held stay in the cells.
 */
export function FeedbackReadError() {
  const handle = useResultFeedbackHandle();
  if (!handle?.readError) return null;
  return (
    <HStack role="alert" gap={2} paddingX={3} paddingY={1.5} textStyle="caption" color="fg.muted">
      <Text>Couldn't load people's feedback.</Text>
      <Button size="2xs" variant="outline" onClick={handle.retryRead}>
        Retry
      </Button>
    </HStack>
  );
}
