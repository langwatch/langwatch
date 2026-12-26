import { Button, HStack, Textarea, VStack } from "@langwatch/design-system/primitives";
import { INSIGHT_COMMENT_MAX } from "@langwatch/insight-contract";
import { useEffect, useRef } from "react";

/**
 * The box a comment to Langy is written in. It opens focused, and holds still while its comment
 * is on its way, so the answer that closes it can only close the comment it carried.
 */
export function InsightCommentComposer({
  text,
  isSending,
  onChange,
  onSend,
  onCancel,
}: {
  text: string;
  isSending: boolean;
  onChange: (text: string) => void;
  onSend: () => void;
  onCancel: () => void;
}) {
  const commentRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    commentRef.current?.focus();
  }, []);

  return (
    <VStack align="stretch" gap={2} marginTop={2} maxWidth="640px">
      <Textarea
        aria-label="Comment to Langy"
        placeholder="Tell Langy what you think, or what to do next"
        size="sm"
        rows={3}
        ref={commentRef}
        maxLength={INSIGHT_COMMENT_MAX}
        readOnly={isSending}
        value={text}
        onChange={(event) => onChange(event.target.value)}
      />
      <HStack gap={2}>
        <Button
          size="xs"
          colorPalette="accent"
          disabled={text.trim() === ""}
          loading={isSending}
          onClick={onSend}
        >
          Send to Langy
        </Button>
        <Button size="xs" variant="ghost" disabled={isSending} onClick={onCancel}>
          Cancel
        </Button>
      </HStack>
    </VStack>
  );
}
