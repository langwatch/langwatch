/**
 * What a PII guardrail that is off does, or what PII detection that is on does without the model.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { Box, Text } from "@langwatch/design-system/primitives";

import { usePiiStatusTerms } from "../../behavior/use-pii-check-terms.ts";
import { usePiiModelAccess } from "../../behavior/use-pii-redaction.ts";
import { engineBadgeOf } from "../../model/online-evaluation-results-words.ts";
import {
  isOlderThanPiiPrice,
  type PiiCheckAge,
  runsOlderPiiChecks,
} from "../../model/pii-older-checks.ts";
import {
  PII_GUARDRAIL_OFF,
  PII_NEEDS_MODEL,
  PII_RUNS_SIMPLE_CHECK,
  piiStatusOf,
} from "../../model/pii-price-words.ts";
import { ConfirmPiiPrice } from "../elements/confirm-pii-price.tsx";
import { PiiPriceOffer, PiiUnavailableOffer } from "./pii-model-offer.tsx";
import { PiiPausedText } from "./pii-paused-text.tsx";

export function PiiStatusLine({
  monitor,
  projectId,
  canManage,
  onConfirm,
}: {
  monitor:
    | (Omit<Parameters<typeof piiStatusOf>[0], "terms"> &
        PiiCheckAge & { id: string; name: string })
    | undefined;
  projectId: string | undefined;
  canManage: boolean;
  onConfirm: () => void;
}) {
  const terms = usePiiStatusTerms({ projectId, monitors: monitor ? [monitor] : undefined });
  const runsPii = !!monitor?.enabled && engineBadgeOf(monitor)?.kind === "pii";
  const access = usePiiModelAccess({
    projectId: projectId ?? "",
    enabled: runsPii && !!projectId,
  });
  if (!monitor) return null;
  const { unavailable, needsPayer } =
    access.status === "ready" ? access : { unavailable: undefined, needsPayer: false };
  const checks = monitor.executionMode === "AS_GUARDRAIL" ? "guardrail" : "traces";
  const runsSimpleCheck = !!terms && runsOlderPiiChecks(terms) && isOlderThanPiiPrice(monitor);
  if (runsPii && unavailable) {
    return (
      <PiiUnavailableOffer
        unavailable={unavailable}
        checks={checks}
        runsSimpleCheck={runsSimpleCheck}
        testId="pii-cannot-run"
      />
    );
  }
  const status = piiStatusOf({ ...monitor, terms });
  if (!status) return null;
  if (status === "off_guardrail") {
    return (
      <Text textStyle="sm" color="fg.muted" data-testid="pii-guardrail-off">
        {PII_GUARDRAIL_OFF}
      </Text>
    );
  }
  if (status === "maximum_reached") {
    if (!terms || terms.pausedUntil === null) return null;
    const { pausedUntil } = terms;
    return (
      <PiiPausedText
        {...terms}
        pausedUntil={pausedUntil}
        checks={checks}
        testId="pii-maximum-reached"
      />
    );
  }
  if (needsPayer) {
    return (
      <PiiPriceOffer
        text={(runsSimpleCheck ? PII_RUNS_SIMPLE_CHECK : PII_NEEDS_MODEL)[checks]}
        onConfirm={onConfirm}
        testId="pii-price-unconfirmed"
      />
    );
  }
  if (!canManage) return null;
  return (
    <Box>
      <ConfirmPiiPrice name={monitor.name} onConfirm={onConfirm} />
    </Box>
  );
}
