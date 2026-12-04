/** A cancelled passkey prompt, or the server's refusal, said plainly. */

import { PasskeyCancelledError } from "@langwatch/browser-host/passkey";
import { PasskeyFailure } from "@langwatch/error-views/passkey-failure";

export function SuspensionPasskeyFailure({ failure }: { failure: unknown }) {
  return (
    <PasskeyFailure
      failure={failure}
      cancelled={failure instanceof PasskeyCancelledError}
      data-testid="suspension-failure"
    />
  );
}
