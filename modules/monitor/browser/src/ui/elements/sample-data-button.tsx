/** Generate sample data, where Your traces has nothing to list. */
import { Button } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { Sparkles } from "lucide-react";

export function SampleDataButton({
  blockedReason,
  onMake,
}: {
  /** Why no sample data can be made now, said on hover. */
  blockedReason: string | undefined;
  onMake: () => void;
}) {
  return (
    <Tooltip content={blockedReason} disabled={blockedReason === undefined} showArrow>
      {/* The span keeps the reason readable over a button that takes no pointer. */}
      <span>
        <Button
          size="xs"
          variant="outline"
          bg="bg.panel"
          disabled={blockedReason !== undefined}
          onClick={onMake}
          data-testid="test-sample"
        >
          <Sparkles size={12} aria-hidden /> Generate sample data
        </Button>
      </span>
    </Tooltip>
  );
}
