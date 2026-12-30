/**
 * Above another module's guardrails that detect PII: why they cannot run here, their price still
 * to accept, or until when the monthly maximum lets everything through.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import { HStack, Text } from "@langwatch/design-system/primitives";
import type { PiiGuardrailsNoticeProps } from "@langwatch/monitor-client";

import { usePiiCheckTerms } from "../../behavior/use-pii-check-terms.ts";
import { usePiiPriceConfirm } from "../../behavior/use-pii-price-confirm.ts";
import { usePiiModelAccess } from "../../behavior/use-pii-redaction.ts";
import { runsOlderPiiChecks } from "../../model/pii-older-checks.ts";
import { PII_RUNS_SIMPLE_CHECK } from "../../model/pii-price-words.ts";
import { ConfirmPiiPrice } from "../elements/confirm-pii-price.tsx";
import { PiiPriceOffer, PiiUnavailableOffer } from "./pii-model-offer.tsx";
import { PiiPausedText } from "./pii-paused-text.tsx";
import { PiiPriceDialog } from "./pii-price-dialog.tsx";

export function PiiGuardrailsNotice({ projectId }: PiiGuardrailsNoticeProps) {
  const read = usePiiCheckTerms({ projectId, enabled: true });
  const access = usePiiModelAccess({ projectId, enabled: true });
  const piiPrice = usePiiPriceConfirm();
  if (access.status === "ready" && access.unavailable) {
    const runsSimpleCheck = read.status === "ready" && runsOlderPiiChecks(read.terms);
    return (
      <PiiUnavailableOffer
        unavailable={access.unavailable}
        checks="guardrails"
        runsSimpleCheck={runsSimpleCheck}
        testId="pii-guardrails-notice"
      />
    );
  }
  if (read.status !== "ready") return null;
  const { kind, pausedUntil, ...use } = read.terms;
  if (kind === "not_accepted" && access.status === "ready" && access.needsPayer) {
    return (
      <>
        <PiiPriceOffer
          text={PII_RUNS_SIMPLE_CHECK.guardrails}
          onConfirm={piiPrice.offer}
          testId="pii-guardrails-notice"
        />
        <PiiPriceDialog projectId={projectId} asked={piiPrice} />
      </>
    );
  }
  if (kind === "not_accepted") {
    return (
      <HStack gap={3} data-testid="pii-guardrails-notice">
        <Text textStyle="sm" color="fg.muted">
          The price of PII detection is not accepted yet.
        </Text>
        <ConfirmPiiPrice name="PII detection" onConfirm={piiPrice.offer} />
        <PiiPriceDialog projectId={projectId} asked={piiPrice} />
      </HStack>
    );
  }
  if (pausedUntil === null) return null;
  return (
    <PiiPausedText
      {...use}
      pausedUntil={pausedUntil}
      checks="guardrails"
      testId="pii-guardrails-notice"
    />
  );
}
