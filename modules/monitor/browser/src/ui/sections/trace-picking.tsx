/**
 * Choosing the traces Test it runs on by hand: the button that opens the Trace Explorer over the
 * page, and, once some are picked, what they are and the way back to the query's own matches.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { Lent, useLent } from "@langwatch/browser-host/lent";
import { DisabledReason, type DisabledReasonFix } from "@langwatch/design-system/disabled-reason";
import { Button, HStack, Text } from "@langwatch/design-system/primitives";
import { ONLINE_EVALUATION_TEST_MAX_TRACES } from "@langwatch/evaluation-contract";
import { type PickedTrace, TracePickerToken } from "@langwatch/trace-client";
import { ListChecks } from "lucide-react";
import { useState } from "react";

const PICK_LABEL = "Select from Trace Explorer";

export type TracePicking = Readonly<{
  /** The traces picked by hand; empty while Test it lists the query's own matches. */
  picked: readonly PickedTrace[];
  /** "Your 3 traces", once some are picked. */
  title: string;
  onPick: (traces: readonly PickedTrace[]) => void;
  /** Why this evaluation cannot run on picked traces, and the press that lets it. */
  blocked?: Readonly<{ reason: string; fix?: DisabledReasonFix | undefined }> | undefined;
}>;

/** The Trace Explorer as a window, from a button; nothing where no module lends one. */
export function PickTraces({ picking }: { picking: TracePicking }) {
  const canPick = useLent(TracePickerToken) !== undefined;
  const [isOpen, setIsOpen] = useState(false);
  if (!canPick) return null;
  const { blocked, picked, onPick } = picking;
  const button = (
    <Button
      size="xs"
      variant="outline"
      bg="bg.panel"
      flexShrink={0}
      disabled={blocked !== undefined}
      onClick={() => setIsOpen(true)}
      data-testid="pick-traces"
    >
      <ListChecks size={12} aria-hidden /> {picked.length > 0 ? "Change selection" : PICK_LABEL}
    </Button>
  );
  return (
    <>
      {blocked ? (
        <DisabledReason label={PICK_LABEL} {...blocked} data-testid="pick-traces-off">
          {button}
        </DisabledReason>
      ) : (
        button
      )}
      {isOpen && (
        <Lent
          of={TracePickerToken}
          props={{
            title: "Trace Explorer",
            instruction: "Select the traces you want to use for testing",
            actionLabel: "Use to test the evaluator",
            max: ONLINE_EVALUATION_TEST_MAX_TRACES,
            picked,
            onPick: (traces) => {
              setIsOpen(false);
              onPick(traces);
            },
            onClose: () => setIsOpen(false),
          }}
          fallback={null}
        />
      )}
    </>
  );
}

/** What stands in place of the range once traces are picked, with the way back to it. */
export function PickedTitle({ picking }: { picking: TracePicking }) {
  return (
    <HStack gap={2} flex={1} minWidth={0} flexWrap="wrap" rowGap={0}>
      <Text textStyle="sm" fontWeight="medium" data-testid="picked-traces">
        {picking.title}
      </Text>
      <Button
        variant="plain"
        size="xs"
        height="auto"
        padding={0}
        color="fg.muted"
        fontWeight="medium"
        textDecoration="underline"
        textUnderlineOffset="3px"
        _hover={{ color: "fg" }}
        onClick={() => picking.onPick([])}
        data-testid="picked-traces-clear"
      >
        Back to the latest matches
      </Button>
    </HStack>
  );
}
