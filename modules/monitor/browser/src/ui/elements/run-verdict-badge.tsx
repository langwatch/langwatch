/**
 * A run's verdict. Hovering it says why, with the run's time and cost. A run that a used-up limit
 * stopped links to the page that lifts it, in a new tab so an unsaved draft stays.
 * @see modules/monitor/specs/evaluation-spending-limit.feature
 */
import { Link } from "@langwatch/browser-host/link";
import { Badge, Box, Text, VStack } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { ArrowUpRight } from "lucide-react";

import { type JudgedRun, runFactsOf, runReasonOf } from "../../model/judged-run-words.ts";
import { useSpendingLimit } from "../../model/spending-limit-context.ts";

function HoverWords({ reason, facts }: { reason: string | undefined; facts: string }) {
  return (
    <VStack align="start" gap={1} maxWidth="320px" data-testid="verdict-hover">
      {reason !== undefined && (
        <Text textStyle="xs" lineClamp={8} whiteSpace="pre-wrap">
          {reason}
        </Text>
      )}
      {facts !== "" && (
        <Text textStyle="xs" opacity={0.75}>
          {facts}
        </Text>
      )}
    </VStack>
  );
}

export function RunVerdictBadge({
  text,
  palette,
  run,
  variant = "subtle",
  testId,
}: {
  text: string;
  palette: string;
  run: JudgedRun;
  variant?: "subtle" | "outline";
  testId: string;
}) {
  const limit = useSpendingLimit(run);
  const badge = (
    <Badge
      colorPalette={palette}
      variant={variant}
      maxWidth="full"
      truncate
      flexShrink={0}
      data-testid={testId}
      data-palette={palette}
    >
      {text}
      {limit?.action && <ArrowUpRight size={12} aria-hidden />}
    </Badge>
  );
  if (limit?.action) {
    return (
      <Tooltip
        content={
          <HoverWords reason={limit.why} facts={`${limit.action.label} (opens a new tab)`} />
        }
        showArrow
      >
        <Link
          href={limit.action.href}
          isExternal
          aria-label={`${limit.label}. ${limit.why} ${limit.action.label}`}
          onClick={(event) => event.stopPropagation()}
          display="inline-flex"
          data-testid="verdict-limit-link"
        >
          {badge}
        </Link>
      </Tooltip>
    );
  }
  const reason = limit?.why ?? runReasonOf(run);
  const facts = runFactsOf(run);
  if (reason === undefined && facts === "") return badge;
  return (
    <Tooltip content={<HoverWords reason={reason} facts={facts} />} showArrow>
      <Box as="span" display="inline-flex" maxWidth="full" data-testid="verdict-why">
        {badge}
      </Box>
    </Tooltip>
  );
}
