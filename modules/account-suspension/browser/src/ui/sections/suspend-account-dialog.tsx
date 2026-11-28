/** Enter a person's id, read what suspending them changes, give a reason, sign with a passkey. */

import {
  ACCOUNT_SUSPENSION_REASON_MAX_LENGTH,
  type AccountSuspensionDecided,
  type AccountSuspensionDecision,
} from "@langwatch/account-suspension-contract";
import { Dialog } from "@langwatch/design-system/dialog";
import {
  Button,
  Field,
  HStack,
  Input,
  Textarea,
  VStack,
} from "@langwatch/design-system/primitives";
import { SkeletonRows } from "@langwatch/design-system/skeletons";
import { HandledErrorAlert } from "@langwatch/error-views";
import { useState } from "react";

import { useSuspensionPreview } from "../../behavior/use-suspensions.ts";
import { SuspensionPreview } from "../blocks/suspension-preview.tsx";
import { SuspendedSummary } from "../elements/suspended-summary.tsx";
import { SuspensionPasskeyFailure } from "../elements/suspension-passkey-failure.tsx";

export function SuspendAccountDialog({
  open,
  onClose,
  signing,
  signDecision,
}: {
  open: boolean;
  onClose: () => void;
  signing: boolean;
  signDecision: (decision: AccountSuspensionDecision) => Promise<AccountSuspensionDecided>;
}) {
  const [typedId, setTypedId] = useState("");
  const [userId, setUserId] = useState("");
  const [reason, setReason] = useState("");
  const [reasonMissing, setReasonMissing] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [done, setDone] = useState<AccountSuspensionDecided | null>(null);
  const preview = useSuspensionPreview({ userId });

  const close = () => {
    setTypedId("");
    setUserId("");
    setReason("");
    setReasonMissing(false);
    setFailure(null);
    setDone(null);
    onClose();
  };

  const submit = async () => {
    if (!preview.data) {
      setUserId(typedId.trim());
      return;
    }
    if (reason.trim() === "") {
      setReasonMissing(true);
      return;
    }
    setFailure(null);
    try {
      setDone(await signDecision({ action: "suspend", userId, reason: reason.trim() }));
    } catch (error) {
      setFailure(error);
    }
  };

  if (done?.action === "suspend") {
    return (
      <Dialog
        open={open}
        onClose={close}
        title="Account suspended"
        size="md"
        cancelLabel={null}
        primaryAction={{ label: "Done", onClick: close, "data-testid": "suspension-done" }}
      >
        <SuspendedSummary result={done.result} />
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Suspend an account"
      description="Signs the person out everywhere and switches off what only they can reach. You can lift it later."
      size="md"
      role="alertdialog"
      busy={signing}
      onSubmit={() => void submit()}
      primaryAction={{
        type: "submit",
        label: preview.data ? "Suspend with passkey" : "Look up",
        danger: preview.data !== undefined,
        loading: signing || preview.isLoading,
        "data-testid": "suspension-submit",
      }}
    >
      <VStack align="stretch" gap={4}>
        <Field.Root>
          <Field.Label>User id</Field.Label>
          <HStack gap={2}>
            <Input
              value={typedId}
              autoComplete="off"
              placeholder="user_..."
              data-testid="suspension-user-id-input"
              onChange={(event) => {
                setTypedId(event.target.value);
                setUserId("");
                setFailure(null);
              }}
            />
            <Button
              variant="outline"
              size="sm"
              disabled={typedId.trim() === ""}
              onClick={() => setUserId(typedId.trim())}
            >
              Look up
            </Button>
          </HStack>
        </Field.Root>
        {userId !== "" && preview.error ? <HandledErrorAlert error={preview.error} /> : null}
        {userId !== "" && preview.isLoading ? <SkeletonRows rows={3} /> : null}
        {preview.data && <SuspensionPreview preview={preview.data} />}
        {preview.data && (
          <Field.Root invalid={reasonMissing}>
            <Field.Label>Reason</Field.Label>
            <Textarea
              value={reason}
              maxLength={ACCOUNT_SUSPENSION_REASON_MAX_LENGTH}
              placeholder="What this account did, and where the evidence is"
              data-testid="suspension-reason-input"
              onChange={(event) => {
                setReason(event.target.value);
                setReasonMissing(false);
              }}
            />
            <Field.HelperText>Recorded in the audit log with your name.</Field.HelperText>
            <Field.ErrorText>Give a reason.</Field.ErrorText>
          </Field.Root>
        )}
        {failure !== null && <SuspensionPasskeyFailure failure={failure} />}
      </VStack>
    </Dialog>
  );
}
