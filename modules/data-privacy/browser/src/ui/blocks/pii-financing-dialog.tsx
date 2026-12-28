import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { Link, Text, VStack } from "@langwatch/design-system/primitives";

import type { PiiFinancingConsent } from "../../behavior/use-pii-financing-consent.ts";

/** Asks an admin to start paying for PII redaction, with what it is likely to cost a month. */
export function PiiFinancingDialog({ consent }: { consent: PiiFinancingConsent }) {
  const { question } = consent;
  return (
    <ConfirmDialog
      open={question !== null}
      onClose={consent.cancel}
      onConfirm={consent.confirm}
      title={question?.title ?? ""}
      description={question?.description ?? ""}
      confirmLabel={question?.confirmLabel}
      tone="default"
    >
      {question?.kind === "accept" && (
        <VStack align="start" gap={1} data-testid="pii-financing-estimate">
          {question.estimate && (
            <>
              <Text textStyle="sm" color="fg.muted">
                Estimated cost
              </Text>
              <Text textStyle="2xl" fontWeight="semibold">
                {question.estimate}
              </Text>
            </>
          )}
          <Text textStyle="sm" color="fg.muted">
            {question.basis}
          </Text>
          <Text textStyle="sm" color="fg.muted">
            {question.otherUse}
          </Text>
        </VStack>
      )}
      {question?.kind === "not-chargeable" && (
        <Link href={question.contact.href} variant="underline" textStyle="sm" color="fg.link">
          {question.contact.label}
        </Link>
      )}
    </ConfirmDialog>
  );
}
