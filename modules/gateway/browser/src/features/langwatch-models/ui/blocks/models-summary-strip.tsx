import { Button, Grid, HStack, Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import { StatTile, StatTileFigure } from "@langwatch/design-system/stat-tile";
import {
  allowanceLabelOf,
  FREE_ALLOWANCE_LABEL,
  freeAllowanceText,
} from "@langwatch/instant-eval-client";

import { refusedPermissionOf } from "../../../../model/permission-refusal.ts";
import { PermissionRefusedNotice } from "../../../../ui/elements/permission-required-notice.tsx";
import { usdText } from "../../model/usage-figures.ts";

/**
 * One figure of the strip: on its way, not available, refused for a missing grant, or read.
 * Never a zero in place of any of them.
 */
export type StripFigure<Value> =
  | Readonly<{ state: "loading" }>
  | Readonly<{ state: "refused"; error: unknown }>
  | Readonly<{ state: "unavailable"; retry: () => void }>
  | Readonly<{ state: "none" }>
  | Readonly<{ state: "read"; value: Value }>;

/** The month's spend, and whether it covers only the projects the reader may see. */
export type SpentFigure = Readonly<{ totalUsd: string; isPartial: boolean }>;

export type FreeAllowanceFigure = Readonly<{
  budgetUsd: number;
  remainingUsd: number;
  /** A monthly maximum, which starts again on the 1st (UTC). */
  isMonthly?: boolean;
}>;

/** The line that says a figure is missing, with the way to ask for it again. */
function UnavailableLine({
  text,
  retryLabel,
  retry,
}: {
  text: string;
  retryLabel: string;
  retry: () => void;
}) {
  return (
    <HStack gap={2}>
      <Text fontSize="sm" color="fg.muted">
        {text}
      </Text>
      <Button size="xs" variant="outline" aria-label={retryLabel} onClick={retry}>
        Retry
      </Button>
    </HStack>
  );
}

function FigureSkeleton({ label }: { label: string }) {
  return (
    <StatTile variant="showcase" label={label} aria-busy="true">
      <Skeleton height="6" width="24" />
    </StatTile>
  );
}

function isSameGrantAsSpend({
  spent,
  allowance,
}: {
  spent: StripFigure<SpentFigure>;
  allowance: StripFigure<FreeAllowanceFigure>;
}): boolean {
  if (spent.state !== "refused" || allowance.state !== "refused") return false;
  const grant = refusedPermissionOf(spent.error);
  // Two refusals that name no grant are not known to be the same one: each shows its notice.
  return grant !== void 0 && grant === refusedPermissionOf(allowance.error);
}

/** Spend this month, and what is left of the free allowance. */
export function ModelsSummaryStrip({
  spent,
  allowance,
}: {
  spent: StripFigure<SpentFigure>;
  allowance: StripFigure<FreeAllowanceFigure>;
}) {
  return (
    <VStack align="stretch" gap={2} data-testid="models-summary-strip">
      {/* Wide enough for "1.00 of 1.00 USD left", so a narrow page wraps a tile, not the text. */}
      <Grid gridTemplateColumns="repeat(auto-fit, minmax(min(100%, 240px), 1fr))" gap={3}>
        {spent.state === "loading" && <FigureSkeleton label="Spent this month" />}
        {spent.state === "read" && (
          <StatTile variant="showcase" label="Spent this month">
            <StatTileFigure>{usdText({ usd: Number(spent.value.totalUsd) })}</StatTileFigure>
          </StatTile>
        )}
        {allowance.state === "loading" && <FigureSkeleton label={FREE_ALLOWANCE_LABEL} />}
        {allowance.state === "read" && (
          <StatTile variant="showcase" label={allowanceLabelOf(allowance.value)}>
            <StatTileFigure>{freeAllowanceText(allowance.value)}</StatTileFigure>
          </StatTile>
        )}
      </Grid>
      {spent.state === "read" && spent.value.isPartial && (
        <Text fontSize="xs" color="fg.muted" data-testid="models-spend-partial-note">
          Spent this month covers the projects you have access to.
        </Text>
      )}
      {spent.state === "refused" && <PermissionRefusedNotice error={spent.error} />}
      {/* Both refused for the same grant need one notice; different grants need both named. */}
      {allowance.state === "refused" && !isSameGrantAsSpend({ spent, allowance }) && (
        <PermissionRefusedNotice error={allowance.error} />
      )}
      {spent.state === "unavailable" && (
        <UnavailableLine
          text="Spend this month could not be read just now."
          retryLabel="Retry spend"
          retry={spent.retry}
        />
      )}
      {allowance.state === "unavailable" && (
        <UnavailableLine
          text="The free allowance could not be read just now."
          retryLabel="Retry allowance"
          retry={allowance.retry}
        />
      )}
    </VStack>
  );
}
