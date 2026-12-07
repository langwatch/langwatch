import { Alert } from "@langwatch/design-system/primitives";
import { Lock } from "lucide-react";

/** What a member sees on Data deletion: who can do it, and no history. */
export function MemberLockedPanel() {
  return (
    <Alert.Root status="neutral" data-testid="data-deletion-member-lock">
      <Alert.Indicator>
        <Lock size={18} />
      </Alert.Indicator>
      <Alert.Content>
        <Alert.Title>Only project admins can delete a person's data</Alert.Title>
        <Alert.Description>
          Ask an admin of your organization. The request history is visible to admins only, since it
          names the people it was for.
        </Alert.Description>
      </Alert.Content>
    </Alert.Root>
  );
}
