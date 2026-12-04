/** The staff access screens' passkey failure, under the test id their scenarios read. */

import { Link } from "@langwatch/browser-host/link";
import { PasskeyCancelledError } from "@langwatch/browser-host/passkey";
import { Banner } from "@langwatch/design-system/banner";
import { FormattedDate } from "@langwatch/design-system/formatted-date";
import { Text } from "@langwatch/design-system/primitives";
import { PasskeyFailure as SharedPasskeyFailure } from "@langwatch/error-views/passkey-failure";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";

const AGENTS_PAGE = "/ops/agents";

export function PasskeyFailure({ failure, onRetry }: { failure: unknown; onRetry?: () => void }) {
  const handled = readHandledError(failure);
  if (handled?.code === "staff_approval_passkey_not_marked") {
    return (
      <Banner
        status="warning"
        title="Approve with the passkey marked for approvals"
        data-testid="staff-access-ceremony-failed"
      >
        <Text as="span">
          Only the passkey you mark for approvals can approve staff access. If you have not marked
          one yet,{" "}
          <Link href={AGENTS_PAGE} data-testid="staff-access-mark-passkey-link">
            mark one on the agents page
          </Link>
          , then approve with it.
        </Text>
      </Banner>
    );
  }
  if (handled?.code === "staff_passkey_too_new") {
    const usableFrom = typeof handled.meta.usableFrom === "string" ? handled.meta.usableFrom : null;
    const newerThanRequest = handled.meta.reason === "newer_than_request";
    return (
      <Banner
        status="warning"
        title="This passkey is too new to approve staff access"
        data-testid="staff-access-ceremony-failed"
      >
        <Text as="span">
          {newerThanRequest
            ? "The passkey marked for approvals was added after this request was made, so it cannot approve it. "
            : "A passkey approves staff access once it is a day old. "}
          {usableFrom && (
            <>
              It can approve from <FormattedDate value={usableFrom} />
              {newerThanRequest ? ", for a request your agent makes after that. " : ". "}
            </>
          )}
          To approve now, mark an older passkey on{" "}
          <Link href={AGENTS_PAGE} data-testid="staff-access-mark-passkey-link">
            the agents page
          </Link>
          .
        </Text>
      </Banner>
    );
  }
  return (
    <SharedPasskeyFailure
      failure={failure}
      cancelled={failure instanceof PasskeyCancelledError}
      onRetry={onRetry}
      data-testid="staff-access-ceremony-failed"
    />
  );
}
