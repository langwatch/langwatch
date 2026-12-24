import { Dialog } from "@langwatch/design-system/dialog";
import { Text } from "@langwatch/design-system/primitives";

import { useOpsToaster } from "../../../../behavior/ops-feedback.ts";
import { useAcceptSignUp } from "../../behavior/use-sign-up-reviews.ts";

/** Confirms Accept on a screened sign-up: the review clears and the fact names the operator. */
export function AcceptSignUpDialog({
  user,
  onClose,
}: {
  user: { id: string; name: string | null; email: string | null } | null;
  onClose: () => void;
}) {
  const toaster = useOpsToaster();
  const accept = useAcceptSignUp({
    onAccepted: () => {
      toaster.create({ title: "Sign-up accepted", type: "success", duration: 3000 });
      onClose();
    },
  });

  return (
    <Dialog
      open={!!user}
      onClose={onClose}
      title="Accept this sign-up?"
      busy={accept.isPending}
      primaryAction={{
        label: "Accept",
        loading: accept.isPending,
        onClick: () => {
          if (user) accept.mutate({ userId: user.id });
        },
      }}
    >
      <Text fontSize="sm" color="fg.muted">
        The screening flagged{" "}
        <Text as="span" fontWeight="semibold" color="fg">
          {user?.name ?? user?.email ?? user?.id}
        </Text>
        . Accepting clears the review; it is recorded with your id.
      </Text>
    </Dialog>
  );
}
