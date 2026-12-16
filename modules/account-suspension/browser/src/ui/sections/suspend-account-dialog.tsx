/** Enter people's ids, read what suspending each changes, give one reason, sign once. */

import {
  ACCOUNT_SUSPENSION_BATCH_MAX,
  ACCOUNT_SUSPENSION_REASON_MAX_LENGTH,
  type AccountSuspensionDecided,
  type AccountSuspensionDecision,
} from "@langwatch/account-suspension-contract";
import { Banner } from "@langwatch/design-system/banner";
import { Dialog } from "@langwatch/design-system/dialog";
import { Button, Field, Text, Textarea, VStack } from "@langwatch/design-system/primitives";
import { SkeletonRows } from "@langwatch/design-system/skeletons";
import { HandledErrorAlert } from "@langwatch/error-views";
import { useEffect, useState } from "react";

import { useSuspensionPreview } from "../../behavior/use-suspensions.ts";
import { suspendResultTitle, userIdsIn } from "../../model/suspension-copy.ts";
import { SuspensionPreview } from "../blocks/suspension-preview.tsx";
import { SuspendedSummary } from "../elements/suspended-summary.tsx";
import { SuspensionPasskeyFailure } from "../elements/suspension-passkey-failure.tsx";

export function SuspendAccountDialog({
  open,
  initialUserId,
  onClose,
  signing,
  signDecision,
}: {
  open: boolean;
  /** The account a link named: filled in and looked up as the dialog opens. */
  initialUserId?: string;
  onClose: () => void;
  signing: boolean;
  signDecision: (decision: AccountSuspensionDecision) => Promise<AccountSuspensionDecided>;
}) {
  const [typedIds, setTypedIds] = useState("");
  const [userIds, setUserIds] = useState<string[]>([]);
  useEffect(() => {
    if (!open || !initialUserId) return;
    setTypedIds(initialUserId);
    setUserIds([initialUserId]);
  }, [open, initialUserId]);
  const [tooMany, setTooMany] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonMissing, setReasonMissing] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [done, setDone] = useState<AccountSuspensionDecided | null>(null);
  const preview = useSuspensionPreview({ userIds });
  const anyToSuspend = (preview.data?.accounts ?? []).some(
    (account) => account.outcome === "previewed",
  );

  const close = () => {
    setTypedIds("");
    setUserIds([]);
    setTooMany(false);
    setReason("");
    setReasonMissing(false);
    setFailure(null);
    setDone(null);
    onClose();
  };

  const lookUp = () => {
    const ids = userIdsIn(typedIds);
    setTooMany(ids.length > ACCOUNT_SUSPENSION_BATCH_MAX);
    setUserIds(ids.length > ACCOUNT_SUSPENSION_BATCH_MAX ? [] : ids);
  };

  const submit = async () => {
    if (!anyToSuspend) {
      lookUp();
      return;
    }
    if (reason.trim() === "") {
      setReasonMissing(true);
      return;
    }
    setFailure(null);
    try {
      setDone(await signDecision({ action: "suspend", userIds, reason: reason.trim() }));
    } catch (error) {
      setFailure(error);
    }
  };

  if (done?.action === "suspend") {
    return (
      <Dialog
        open={open}
        onClose={close}
        title={suspendResultTitle(done)}
        size="md"
        cancelLabel={null}
        primaryAction={{ label: "Done", onClick: close, "data-testid": "suspension-done" }}
      >
        <VStack align="stretch" gap={4}>
          {done.outcomes.map((outcome) =>
            outcome.outcome === "suspended" ? (
              <SuspendedSummary key={outcome.userId} result={outcome.result} />
            ) : (
              <Text key={outcome.userId} color="fg.error" data-testid="suspension-refused">
                {`${outcome.userId} was not suspended: ${outcome.message}`}
              </Text>
            ),
          )}
        </VStack>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Suspend accounts"
      description="Signs each person out everywhere and switches off what only they can reach. You can lift it later."
      size="md"
      role="alertdialog"
      busy={signing}
      onSubmit={() => void submit()}
      primaryAction={{
        type: "submit",
        label: anyToSuspend ? "Suspend with passkey" : "Look up",
        danger: anyToSuspend,
        loading: signing || preview.isLoading,
        "data-testid": "suspension-submit",
      }}
    >
      <VStack align="stretch" gap={4}>
        <Field.Root invalid={tooMany}>
          <Field.Label>{`User ids, one per line (up to ${ACCOUNT_SUSPENSION_BATCH_MAX})`}</Field.Label>
          <Textarea
            value={typedIds}
            autoComplete="off"
            rows={3}
            placeholder="user_..."
            data-testid="suspension-user-id-input"
            onChange={(event) => {
              setTypedIds(event.target.value);
              setUserIds([]);
              setTooMany(false);
              setFailure(null);
            }}
          />
          <Field.ErrorText>{`Name at most ${ACCOUNT_SUSPENSION_BATCH_MAX} people at once.`}</Field.ErrorText>
          <Button
            variant="outline"
            size="sm"
            alignSelf="start"
            marginTop={2}
            disabled={typedIds.trim() === ""}
            onClick={lookUp}
          >
            Look up
          </Button>
        </Field.Root>
        {userIds.length > 0 && preview.error ? <HandledErrorAlert error={preview.error} /> : null}
        {userIds.length > 0 && preview.isLoading ? <SkeletonRows rows={3} /> : null}
        {preview.data?.accounts.map((account) =>
          account.outcome === "previewed" ? (
            <SuspensionPreview key={account.userId} preview={account.preview} />
          ) : (
            <Banner
              key={account.userId}
              status="warning"
              placement="inline"
              title={`${account.userId} will not be suspended`}
              data-testid="suspension-preview-refused"
            >
              {account.message}
            </Banner>
          ),
        )}
        {anyToSuspend && (
          <Field.Root invalid={reasonMissing}>
            <Field.Label>Reason</Field.Label>
            <Textarea
              value={reason}
              maxLength={ACCOUNT_SUSPENSION_REASON_MAX_LENGTH}
              placeholder="What these accounts did, and where the evidence is"
              data-testid="suspension-reason-input"
              onChange={(event) => {
                setReason(event.target.value);
                setReasonMissing(false);
              }}
            />
            <Field.HelperText>
              One reason for everyone named, recorded in the audit log with your name.
            </Field.HelperText>
            <Field.ErrorText>Give a reason.</Field.ErrorText>
          </Field.Root>
        )}
        {failure !== null && <SuspensionPasskeyFailure failure={failure} />}
      </VStack>
    </Dialog>
  );
}
