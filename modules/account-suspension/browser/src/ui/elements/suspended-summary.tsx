/** What one suspension run switched off, and what it left to a human. */

import type { AccountSuspensionResult } from "@langwatch/account-suspension-contract";
import { Alert, Text, VStack } from "@langwatch/design-system/primitives";

import { changedLine, STEP_LABEL } from "../../model/suspension-copy.ts";

export function SuspendedSummary({ result }: { result: AccountSuspensionResult }) {
  const { suspension, changed } = result;
  return (
    <VStack align="stretch" gap={3} data-testid="suspension-summary">
      <Text>{`${suspension.userEmail ?? suspension.userId}: ${changedLine(changed)}.`}</Text>
      {suspension.needsHuman.length > 0 && (
        <Alert.Root status="warning">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>Needs a human</Alert.Title>
            <Alert.Description>
              {`Left alone because someone else is active there: ${suspension.needsHuman.map((org) => org.organizationName).join(", ")}.`}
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
              {`${suspension.failedSteps.map((step) => STEP_LABEL[step]).join(", ")}. Suspend again to finish them.`}
            </Alert.Description>
          </Alert.Content>
        </Alert.Root>
      )}
    </VStack>
  );
}
