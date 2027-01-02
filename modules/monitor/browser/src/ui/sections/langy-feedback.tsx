/**
 * Asked in the row of the verdict the member disagrees with: why, and a button that hands it to
 * Langy. It takes the focus as it opens, so a click on Disagree always leads somewhere.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { useLentOperations } from "@langwatch/browser-host/lent";
import { Button, HStack, Text, Textarea, VStack } from "@langwatch/design-system/primitives";
import { LangyAskToken } from "@langwatch/langy-client";
import { Sparkles } from "lucide-react";

import type { JudgedOn } from "../../model/online-evaluation-judged-on.ts";
import {
  type Disagreement,
  langyFeedbackQuestionOf,
} from "../../model/online-evaluation-test-row.ts";

/** Once it is drawn: the whole box in view, its button too, and the cursor in its text. */
function openOn(box: HTMLElement | null) {
  box?.querySelector("textarea")?.focus({ preventScroll: true });
  box?.scrollIntoView?.({ block: "nearest" });
}

export function LangyFeedback({
  judgedOn,
  disagreements,
  note,
  onNote,
}: {
  judgedOn: JudgedOn;
  /** The verdicts the member disagreed with, at least one. */
  disagreements: readonly Disagreement[];
  note: string;
  onNote: (note: string) => void;
}) {
  const loadLangy = useLentOperations(LangyAskToken);
  if (loadLangy === undefined) return null;
  const ask = async () => {
    const langy = await loadLangy();
    langy.ask({
      question: langyFeedbackQuestionOf({ judgedOn, disagreements, note }),
      askedFrom: "online-evaluation-editor",
    });
  };
  return (
    <VStack
      ref={openOn}
      align="stretch"
      gap={2}
      borderWidth="1px"
      borderColor="orange.muted"
      borderRadius="lg"
      bg="bg.panel"
      padding={3}
      data-testid="test-feedback"
    >
      <Text asChild textStyle="sm" fontWeight="medium">
        <label htmlFor="test-feedback-note">Why do you disagree?</label>
      </Text>
      <Textarea
        id="test-feedback-note"
        size="sm"
        rows={2}
        autoresize
        placeholder="Store credit is not a refund, so this should pass."
        value={note}
        onChange={(event) => onNote(event.target.value)}
      />
      <HStack justify="space-between" gap={2}>
        <Text textStyle="xs" color="fg.muted">
          {disagreements.length > 1 ? `About ${disagreements.length} verdicts` : ""}
        </Text>
        <Button
          size="xs"
          colorPalette="orange"
          onClick={() => void ask()}
          data-testid="test-feedback-ask"
        >
          <Sparkles size={12} /> Ask Langy to improve it
        </Button>
      </HStack>
    </VStack>
  );
}
