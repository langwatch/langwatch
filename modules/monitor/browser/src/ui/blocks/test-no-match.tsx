/**
 * What an empty test list says: why no trace is listed, the click that widens the range, and
 * sample data to try the evaluation on meanwhile.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { Box, Button, Code, Text } from "@langwatch/design-system/primitives";

import { SampleDataButton } from "../elements/sample-data-button.tsx";

/** What makes sample rows, and why it cannot now. */
export type SampleOffer = Readonly<{ blockedReason: string | undefined; onMake: () => void }>;

function WhyEmpty({
  checkedWords = "No trace in this window matches the query",
  widen,
}: {
  checkedWords?: string | undefined;
  widen?: Readonly<{ words: string; action: string; onWiden: () => void }> | undefined;
}) {
  return (
    <>
      {`${checkedWords}.`}
      {widen && (
        <>
          {` ${widen.words} `}
          <Button
            variant="plain"
            size="2xs"
            height="auto"
            padding={0}
            color="fg.link"
            onClick={widen.onWiden}
            data-testid="test-widen"
          >
            {widen.action}
          </Button>
        </>
      )}
    </>
  );
}

export function TestNoMatch({
  hasNoConversationIds,
  sample,
  ...why
}: Parameters<typeof WhyEmpty>[0] & {
  /** Whether the list is empty because the range's traces carry no conversation id. */
  hasNoConversationIds: boolean;
  sample: SampleOffer | undefined;
}) {
  return (
    <>
      <Text as="div" textStyle="xs" color="fg.muted" data-testid="test-empty">
        {hasNoConversationIds ? (
          <>
            Your traces have no conversation id. Set <Code>gen_ai.conversation.id</Code> on your
            spans.
          </>
        ) : (
          <WhyEmpty {...why} />
        )}
      </Text>
      {sample && (
        <Box>
          <SampleDataButton {...sample} />
        </Box>
      )}
    </>
  );
}
