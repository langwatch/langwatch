/** A cancelled passkey prompt, or the server's refusal, said plainly under the form or dialog. */
import { PasskeyCancelledError } from "@langwatch/browser-host/passkey";
import { PasskeyFailure } from "@langwatch/error-views/passkey-failure";

export function PlusAddressDomainFailure({ failure }: { failure: unknown }) {
  return (
    <PasskeyFailure
      failure={failure}
      cancelled={failure instanceof PasskeyCancelledError}
      data-testid="plus-address-domains-refusal"
    />
  );
}
