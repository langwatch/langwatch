/** The staff access screens' passkey failure, under the test id their scenarios read. */

import { PasskeyCancelledError } from "@langwatch/browser-host/passkey";
import { PasskeyFailure as SharedPasskeyFailure } from "@langwatch/error-views/passkey-failure";

export function PasskeyFailure({ failure, onRetry }: { failure: unknown; onRetry?: () => void }) {
  return (
    <SharedPasskeyFailure
      failure={failure}
      cancelled={failure instanceof PasskeyCancelledError}
      onRetry={onRetry}
      data-testid="staff-access-ceremony-failed"
    />
  );
}
