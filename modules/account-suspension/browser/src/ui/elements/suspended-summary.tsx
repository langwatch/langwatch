/** What one suspension run switched off, and what it left to a human. */

import type { AccountSuspensionResult } from "@langwatch/account-suspension-contract";
import { Alert, Text, VStack } from "@langwatch/design-system/primitives";

import { changedLine, STEP_LABEL } from "../../model/suspension-copy.ts";

export function SuspendedSummary({ result }: { result: AccountSuspensionResult }) {
  const { suspension, changed } = result;
  const who = suspension.userEmail ?? suspension.userId;
  if (suspension.status === "lifted" || suspension.status === "lifting") {
    return (
      <Text data-testid="suspension-summary">
        {`A lift of this suspension landed while it ran. Ops: suspensions shows where ${who} stands now.`}
      </Text>
    );
  }
  return (
    <VStack align="stretch" gap={3} data-testid="suspension-summary">
      <Text>{`Switched off for ${who}: ${changedLine(changed)}.`}</Text>
      {suspension.needsHuman.length > 0 && (
        <Alert.Root status="warning">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>Needs a human</Alert.Title>
            <Alert.Description>
              {`Only this person's own gateway keys were revoked where someone else is active: ${suspension.needsHuman.map((org) => org.organizationName).join(", ")}.`}
            </Alert.Description>
          </Alert.Content>
        </Alert.Root>
      )}
      {suspension.failedSteps.length > 0 && (
        <Alert.Root status="error">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>Some steps did not finish</Alert.Title>
            <Alert.Description>
              {`${suspension.failedSteps.map((step) => STEP_LABEL[step]).join(", ")}. They are retried automatically, or suspend again to finish them now.`}
            </Alert.Description>
          </Alert.Content>
        </Alert.Root>
      )}
    </VStack>
  );
}
