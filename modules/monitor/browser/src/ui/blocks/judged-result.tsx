/**
 * One opened result of Test it, in one block: the verdict with its time and cost, the reason, and
 * under it "Data sent", folded, which scrolls once it is long.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { Link } from "@langwatch/browser-host/link";
import { Box, Button, HStack, Spacer, Text, VStack } from "@langwatch/design-system/primitives";
import { ArrowUpRight, ChevronDown, ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";

import { type JudgedRun, runFactsOf, runReasonOf } from "../../model/judged-run-words.ts";
import { useSpendingLimit } from "../../model/spending-limit-context.ts";
import { ReadableValue } from "../elements/readable-value.tsx";
import { VariableLabel } from "../elements/variable-label.tsx";

const DATA_MAX_HEIGHT = "260px";

/** Each variable as the judge read it, folded until asked for. */
function DataSent({ variables }: { variables: Readonly<Record<string, unknown>> }) {
  const [isOpen, setIsOpen] = useState(false);
  const entries = Object.entries(variables);
  if (entries.length === 0) return null;
  return (
    <Box borderTopWidth="1px" borderColor="border.muted" bg="bg.subtle" data-testid="data-sent">
      <Button
        variant="plain"
        size="xs"
        width="full"
        height="32px"
        paddingX={3}
        gap={1.5}
        justifyContent="flex-start"
        color="fg"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((current) => !current)}
        data-testid="data-sent-toggle"
      >
        {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <Text as="span" textStyle="xs" fontWeight="semibold">
          Data sent
        </Text>
        <Text as="span" textStyle="xs" color="fg.muted" fontWeight="normal" truncate minWidth={0}>
          {entries.map(([name]) => name).join(", ")}
        </Text>
      </Button>
      {isOpen && (
        <VStack
          align="stretch"
          gap={3}
          maxHeight={DATA_MAX_HEIGHT}
          overflowY="auto"
          paddingX={3}
          paddingBottom={3}
          paddingTop={1}
          data-testid="data-sent-values"
        >
          {entries.map(([name, value]) => (
            <VStack key={name} align="stretch" gap={1}>
              <Box>
                <VariableLabel name={name} />
              </Box>
              <ReadableValue value={value} />
            </VStack>
          ))}
        </VStack>
      )}
    </Box>
  );
}

/** Why it was judged so; for a used-up limit, what ran out, the page that lifts it and the error. */
function Reason({ run }: { run: JudgedRun }) {
  const limit = useSpendingLimit(run);
  const reason = limit?.why ?? runReasonOf(run);
  return (
    <VStack align="start" gap={2}>
      <Text
        textStyle="sm"
        lineHeight="1.55"
        whiteSpace="pre-wrap"
        wordBreak="break-word"
        color={reason === undefined ? "fg.muted" : "fg"}
        data-testid="judged-reason"
      >
        {reason ?? "The judge gave no reason."}
      </Text>
      {limit?.said !== undefined && (
        <Text
          textStyle="xs"
          color="fg.muted"
          whiteSpace="pre-wrap"
          wordBreak="break-word"
          data-testid="judged-error"
        >
          {limit.said}
        </Text>
      )}
      {limit?.action && (
        <Button asChild size="xs" variant="outline">
          <Link href={limit.action.href} isExternal>
            {limit.action.label} <ArrowUpRight size={12} />
          </Link>
        </Button>
      )}
    </VStack>
  );
}

export function JudgedResult({
  run,
  badge,
  end,
  variables,
  testId,
}: {
  run: JudgedRun;
  badge: ReactNode;
  /** What stands at the end of the first line, such as the link to the trace. */
  end?: ReactNode;
  /** What the judge was sent; absent where the screen shows it itself. */
  variables?: Readonly<Record<string, unknown>> | undefined;
  testId: string;
}) {
  const facts = runFactsOf(run);
  return (
    <Box borderWidth="1px" borderRadius="lg" bg="bg.panel" overflow="hidden" data-testid={testId}>
      <VStack align="stretch" gap={2} paddingX={3} paddingTop={2.5} paddingBottom={3}>
        <HStack gap={2} flexWrap="wrap" rowGap={1} minHeight="24px">
          {badge}
          {facts !== "" && (
            <Text textStyle="xs" color="fg.muted" data-testid="judged-facts">
              {facts}
            </Text>
          )}
          <Spacer />
          {end}
        </HStack>
        <Reason run={run} />
      </VStack>
      {variables && <DataSent variables={variables} />}
    </Box>
  );
}
