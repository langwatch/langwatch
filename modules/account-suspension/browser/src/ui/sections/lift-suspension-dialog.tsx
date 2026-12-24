/** Lift one suspension with a reason and a passkey; say what came back and what stays off. */

import {
  ACCOUNT_SUSPENSION_REASON_MAX_LENGTH,
  type AccountSuspensionDecided,
  type AccountSuspensionDecision,
  type AccountSuspensionView,
} from "@langwatch/account-suspension-contract";
import { Dialog } from "@langwatch/design-system/dialog";
import { Alert, Field, Text, Textarea, VStack } from "@langwatch/design-system/primitives";
import { useState } from "react";

import { STAYS_OFF_LABEL, STEP_LABEL } from "../../model/suspension-copy.ts";
import { SuspensionPasskeyFailure } from "../elements/suspension-passkey-failure.tsx";

export function LiftSuspensionDialog({
  suspension,
  onClose,
  signing,
  signDecision,
}: {
  suspension: AccountSuspensionView | null;
  onClose: () => void;
  signing: boolean;
  signDecision: (decision: AccountSuspensionDecision) => Promise<AccountSuspensionDecided>;
}) {
  const [reason, setReason] = useState("");
  const [reasonMissing, setReasonMissing] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [done, setDone] = useState<AccountSuspensionDecided | null>(null);
  const who = suspension?.userEmail ?? suspension?.userId ?? "this account";

  const close = () => {
    setReason("");
    setReasonMissing(false);
    setFailure(null);
    setDone(null);
    onClose();
  };

  const submit = async () => {
    if (!suspension) return;
    if (reason.trim() === "") {
      setReasonMissing(true);
      return;
    }
    setFailure(null);
    try {
      setDone(
        await signDecision({
          action: "unsuspend",
          userIds: [suspension.userId],
          reason: reason.trim(),
        }),
      );
    } catch (error) {
      setFailure(error);
    }
  };

  const [outcome] = done?.action === "unsuspend" ? done.outcomes : [];
  if (outcome?.outcome === "refused") {
    return (
      <Dialog
        open
        onClose={close}
        title="Suspension not lifted"
        size="md"
        cancelLabel={null}
        primaryAction={{ label: "Done", onClick: close, "data-testid": "suspension-lift-done" }}
      >
        <Text data-testid="suspension-lift-refused">{`${who}: ${outcome.message}`}</Text>
      </Dialog>
    );
  }
  if (outcome?.outcome === "lifted") {
    const { result } = outcome;
    const unfinished = result.failedSteps.length > 0;
    return (
      <Dialog
        open
        onClose={close}
        title={unfinished ? "Suspension lifted part way" : "Suspension lifted"}
        size="md"
        cancelLabel={null}
        primaryAction={{ label: "Done", onClick: close, "data-testid": "suspension-lift-done" }}
      >
        <VStack align="stretch" gap={3} data-testid="suspension-lift-summary">
          {!result.failedSteps.includes("account") && (
            <Text>
              {result.accountReactivated
                ? `${who} can sign in again.`
                : `${who} stays deactivated: it was deactivated before the suspension.`}
            </Text>
          )}
          <Alert.Root status="info">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>These stay off</Alert.Title>
              <Alert.Description data-testid="suspension-stays-off">
                {`${result.staysOff.map((item) => STAYS_OFF_LABEL[item]).join(", ")}. The person makes new ones and turns triggers back on.`}
              </Alert.Description>
            </Alert.Content>
          </Alert.Root>
          {unfinished && (
            <Alert.Root status="error">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Title>Some steps did not finish</Alert.Title>
                <Alert.Description data-testid="suspension-lift-failed-steps">
                  {`${result.failedSteps.map((step) => STEP_LABEL[step]).join(", ")}. Lift again to finish them.`}
                </Alert.Description>
              </Alert.Content>
            </Alert.Root>
          )}
          {result.membershipsNotRestored.length > 0 && (
            <Alert.Root status="warning">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Title>Some memberships did not come back</Alert.Title>
                <Alert.Description>
                  {result.membershipsNotRestored
                    .map((refusal) => `${refusal.organizationId} (${refusal.code})`)
                    .join(", ")}
                </Alert.Description>
              </Alert.Content>
            </Alert.Root>
          )}
        </VStack>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={suspension !== null}
      onClose={close}
      title={`Lift the suspension of ${who}`}
      description="Gives back sign-in and the memberships the suspension switched off. Keys, sessions and CLI logins stay revoked."
      size="md"
      busy={signing}
      onSubmit={() => void submit()}
      primaryAction={{
        type: "submit",
        label: "Lift with passkey",
        loading: signing,
        "data-testid": "suspension-lift-submit",
      }}
    >
      <VStack align="stretch" gap={4}>
        <Field.Root invalid={reasonMissing}>
          <Field.Label>Reason</Field.Label>
          <Textarea
            value={reason}
            maxLength={ACCOUNT_SUSPENSION_REASON_MAX_LENGTH}
            placeholder="Why this account may come back"
            data-testid="suspension-lift-reason-input"
            onChange={(event) => {
              setReason(event.target.value);
              setReasonMissing(false);
            }}
          />
          <Field.ErrorText>Give a reason.</Field.ErrorText>
        </Field.Root>
        {failure !== null && <SuspensionPasskeyFailure failure={failure} />}
      </VStack>
    </Dialog>
  );
}
