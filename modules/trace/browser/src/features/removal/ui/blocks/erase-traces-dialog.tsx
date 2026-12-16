import { DeleteConfirmationDialog } from "@langwatch/design-system/delete-confirmation-dialog";
import { Alert, Field, Input, Text, VStack } from "@langwatch/design-system/primitives";
import { type ReactNode, useEffect, useState } from "react";

import { GDPR_NOTE, GDPR_WARNING } from "../../model/removal-copy.ts";
import { BillingLine } from "../elements/billing-line.tsx";

/**
 * Delete forever (GDPR). The confirm stays off until the confirmation word is typed: "delete" for
 * picked traces, the user ID itself for a person, so the request can't run on the wrong one.
 */
export function EraseTracesDialog({
  open,
  title,
  lead,
  billingLine,
  confirmationWord,
  loading,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  lead: ReactNode;
  billingLine: string;
  confirmationWord: string;
  loading: boolean;
  onClose: () => void;
  onConfirm: (input: { reference: string }) => void;
}) {
  const [reference, setReference] = useState("");
  useEffect(() => {
    if (open) setReference("");
  }, [open]);

  return (
    <DeleteConfirmationDialog
      open={open}
      onClose={onClose}
      title={title}
      description={lead}
      confirmationWord={confirmationWord}
      caseSensitive
      trimConfirmation
      confirmLabel="Delete forever (GDPR)"
      closeOnConfirm={false}
      isLoading={loading}
      onConfirm={() => onConfirm({ reference })}
      inputTestId="erase-confirmation-input"
      confirmTestId="erase-confirm"
    >
      <VStack align="stretch" gap={3}>
        <Alert.Root status="info" size="sm">
          <Alert.Indicator />
          <Alert.Title fontWeight="normal">{GDPR_NOTE}</Alert.Title>
        </Alert.Root>
        <Alert.Root status="error" size="sm">
          <Alert.Indicator />
          <Alert.Title fontWeight="normal">{GDPR_WARNING}</Alert.Title>
        </Alert.Root>
        <BillingLine text={billingLine} />
        <Field.Root>
          <Field.Label textStyle="sm">
            Reason or reference{" "}
            <Text as="span" color="fg.muted">
              (optional)
            </Text>
          </Field.Label>
          <Input
            value={reference}
            maxLength={200}
            placeholder="e.g. the person's request ID"
            autoComplete="off"
            onChange={(event) => setReference(event.target.value)}
          />
        </Field.Root>
      </VStack>
    </DeleteConfirmationDialog>
  );
}
