/**
 * Switching PII detection on: its price and the button, or what the project needs to run it. Where
 * it has no price it asks nothing and goes ahead.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { Dialog } from "@langwatch/design-system/dialog";
import type { Currency } from "@langwatch/enterprise-billing-contract";
import type { MonitorPiiCheckTerms } from "@langwatch/monitor-contract";
import { useEffect, useRef } from "react";

import { useAcceptPiiPrice, usePiiCheckTerms } from "../../behavior/use-pii-check-terms.ts";
import type { usePiiPriceConfirm } from "../../behavior/use-pii-price-confirm.ts";
import { usePiiPriceCurrency } from "../../behavior/use-pii-price-currency.ts";
import { usePiiModelAccess } from "../../behavior/use-pii-redaction.ts";
import {
  piiChecksHavePrice,
  piiDetectionPriceOf,
  piiYesTextOf,
} from "../../model/pii-price-words.ts";

type Asked = Pick<ReturnType<typeof usePiiPriceConfirm>, "pending" | "confirm" | "close">;
type AskedNow = Asked & { pending: NonNullable<Asked["pending"]> };

export function PiiPriceDialog({ projectId, asked }: { projectId: string; asked: Asked }) {
  if (!asked.pending) return null;
  return <OpenPiiPriceDialog projectId={projectId} asked={{ ...asked, pending: asked.pending }} />;
}

function OpenPiiPriceDialog({ projectId, asked }: { projectId: string; asked: AskedNow }) {
  const access = usePiiModelAccess({ projectId, enabled: true });
  const terms = usePiiCheckTerms({ projectId, enabled: true });
  if (access.status === "error") {
    return (
      <PriceDialog
        asked={asked}
        error={{ title: "Couldn't check PII detection", onRetry: access.retry }}
      />
    );
  }
  if (access.status === "ready" && access.unavailable) {
    const { reason, howToEnable, upgrade } = access.unavailable;
    return (
      <Dialog
        open
        onClose={asked.close}
        title="PII detection"
        description={upgrade ? reason : `${reason} ${howToEnable}`}
        data-testid="pii-price-dialog"
      />
    );
  }
  if (terms.status === "error") {
    return (
      <PriceDialog
        asked={asked}
        error={{ title: "Couldn't load the price", onRetry: terms.retry }}
      />
    );
  }
  const isReady = access.status === "ready" && terms.status === "ready";
  if (terms.status === "ready" && !piiChecksHavePrice(terms.terms)) {
    return <SwitchWithoutPrice isReady={isReady} confirm={asked.confirm} />;
  }
  if (terms.status === "ready" && terms.terms.kind === "not_accepted") {
    return (
      <AcceptPriceDialog
        projectId={projectId}
        isReady={isReady}
        asked={asked}
        terms={terms.terms}
      />
    );
  }
  return <QuotedPriceDialog isReady={isReady} asked={asked} />;
}

/** Nothing to agree to: goes ahead as soon as the model is known to run here. */
function SwitchWithoutPrice({ isReady, confirm }: { isReady: boolean } & Pick<Asked, "confirm">) {
  const hasRun = useRef(false);
  useEffect(() => {
    if (!isReady || hasRun.current) return;
    hasRun.current = true;
    confirm({});
  }, [isReady, confirm]);
  return null;
}

/** Nobody accepted the price yet: an admin's click does, anyone else is told whom to ask. */
function AcceptPriceDialog({
  projectId,
  isReady,
  asked,
  terms,
}: {
  projectId: string;
  isReady: boolean;
  asked: AskedNow;
  terms: MonitorPiiCheckTerms;
}) {
  const { mayAccept, isAccepting, accept } = useAcceptPiiPrice({ projectId });
  if (mayAccept) {
    const confirm: Asked["confirm"] = (answer) =>
      void accept({ onAccepted: () => asked.confirm(answer), onNotChargeable: asked.close });
    return (
      <QuotedPriceDialog
        isReady={isReady}
        isAccepting={isAccepting}
        asked={{ ...asked, confirm }}
        accepts={terms}
      />
    );
  }
  return <AskAnAdminDialog asked={asked} />;
}

function AskAnAdminDialog({ asked }: { asked: AskedNow }) {
  const { currency } = usePiiPriceCurrency();
  const isKnown = currency !== "unknown" && currency !== "loading";
  const price = isKnown ? `${piiDetectionPriceOf(currency)} ` : "";
  return (
    <PriceDialog
      asked={asked}
      description={`${price}Ask an organization admin to accept the price.`}
      {...(asked.pending.offersOff && {
        primaryAction: {
          label: "Save switched off",
          onClick: () => asked.confirm({ enabled: false }),
          "data-testid": "pii-save-off",
        },
      })}
    />
  );
}

/** The price and, where the yes accepts it for the organization, what that starts. */
function quoteOf({
  currency,
  accepts,
}: {
  currency: Currency;
  accepts: MonitorPiiCheckTerms | undefined;
}): string {
  const price = piiDetectionPriceOf(currency);
  return accepts ? `${price} ${piiYesTextOf({ ...accepts, currency })}` : price;
}

function QuotedPriceDialog({
  isReady,
  isAccepting = false,
  asked,
  accepts,
}: {
  isReady: boolean;
  /** The yes is on its way: it can no longer be taken back, so the dialog cannot be closed. */
  isAccepting?: boolean;
  asked: AskedNow;
  /** The terms the yes starts, where it also accepts the price for the whole organization. */
  accepts?: MonitorPiiCheckTerms;
}) {
  const { currency, readAgain } = usePiiPriceCurrency();
  if (currency === "unknown") {
    return (
      <PriceDialog asked={asked} error={{ title: "Couldn't load the price", onRetry: readAgain }} />
    );
  }
  const isWaiting = currency === "loading";
  return (
    <PriceDialog
      asked={asked}
      busy={isAccepting}
      description={isWaiting ? "Loading price" : quoteOf({ currency, accepts })}
      primaryAction={{
        label: asked.pending.isOn ? "Confirm price" : "Switch on",
        onClick: () => asked.confirm({}),
        loading: isWaiting || !isReady || isAccepting,
        "data-testid": "pii-switch-on",
      }}
    />
  );
}

function PriceDialog({
  asked,
  ...rest
}: { asked: AskedNow } & Pick<
  Parameters<typeof Dialog>[0],
  "busy" | "description" | "error" | "primaryAction"
>) {
  return (
    <Dialog
      open
      onClose={asked.close}
      title={
        asked.pending.isOn ? "Confirm the price of PII detection?" : "Switch on PII detection?"
      }
      data-testid="pii-price-dialog"
      {...rest}
    />
  );
}
