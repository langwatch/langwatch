/**
 * Switching PII detection on: its price and the button, or what the project needs to run it. Where
 * it has no price it asks nothing and goes ahead.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { Dialog } from "@langwatch/design-system/dialog";
import { Text } from "@langwatch/design-system/primitives";
import type { Currency } from "@langwatch/enterprise-billing-contract";
import type { EvaluatorUnavailability } from "@langwatch/evaluation-contract";
import type { MonitorPiiCheckTerms } from "@langwatch/monitor-contract";
import { useEffect, useRef } from "react";

import { useAcceptPiiPrice, usePiiCheckTerms } from "../../behavior/use-pii-check-terms.ts";
import type { usePiiPriceConfirm } from "../../behavior/use-pii-price-confirm.ts";
import { usePiiPriceCurrency } from "../../behavior/use-pii-price-currency.ts";
import { usePiiModelAccess } from "../../behavior/use-pii-redaction.ts";
import { usePlanUpgrade } from "../../behavior/use-plan-upgrade.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { runsOlderPiiChecks } from "../../model/pii-older-checks.ts";
import {
  PII_SIMPLE_CHECK_INSTEAD,
  PII_SIMPLE_CHECK_OFFER,
  PII_SIMPLE_CHECK_UNREAD,
  piiChecksHavePrice,
  piiDetectionPriceOf,
  piiYesTextOf,
} from "../../model/pii-price-words.ts";

type Asked = Pick<ReturnType<typeof usePiiPriceConfirm>, "pending" | "confirm" | "close">;
type AskedNow = Asked & { pending: NonNullable<Asked["pending"]> };
type SimpleCheck = Readonly<{ label: string; onClick: () => void; "data-testid": string }>;

/** Switching an older one on without a payer, which the server lets through on the simple check. */
function simpleCheckOf({
  asked,
  access,
  terms,
}: {
  asked: AskedNow;
  access: ReturnType<typeof usePiiModelAccess>;
  terms: ReturnType<typeof usePiiCheckTerms>;
}): SimpleCheck | undefined {
  if (!asked.pending.isOlder || access.status !== "ready" || !access.needsPayer) return undefined;
  if (terms.status !== "ready" || !runsOlderPiiChecks(terms.terms)) return undefined;
  return {
    label: "Use the simple check",
    onClick: () => asked.confirm({}),
    "data-testid": "pii-use-simple-check",
  };
}

export function PiiPriceDialog({ projectId, asked }: { projectId: string; asked: Asked }) {
  if (!asked.pending) return null;
  return <OpenPiiPriceDialog projectId={projectId} asked={{ ...asked, pending: asked.pending }} />;
}

function OpenPiiPriceDialog({ projectId, asked }: { projectId: string; asked: AskedNow }) {
  const access = usePiiModelAccess({ projectId, enabled: true });
  const terms = usePiiCheckTerms({ projectId, enabled: true });
  const simpleCheck = simpleCheckOf({ asked, access, terms });
  if (access.status === "error") {
    return (
      <PriceDialog
        asked={asked}
        error={{ title: "Couldn't check PII detection", onRetry: access.retry }}
      />
    );
  }
  if (access.status === "ready" && access.unavailable) {
    const { isOlder } = asked.pending;
    const retry =
      isOlder && access.needsPayer && terms.status === "error" ? terms.retry : undefined;
    return (
      <UnavailableDialog
        asked={asked}
        unavailable={access.unavailable}
        simpleCheck={simpleCheck}
        readSimpleCheckAgain={retry}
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
        simpleCheck={simpleCheck}
        terms={terms.terms}
      />
    );
  }
  return <QuotedPriceDialog isReady={isReady} asked={asked} />;
}

/** The title over one that is on already and no price can be confirmed for: what to do instead. */
function wayTitleOf({
  upgrade,
  link,
  titled,
}: Pick<EvaluatorUnavailability, "upgrade" | "link"> & { titled: string }): string | undefined {
  if (upgrade) return `${titled} to use PII detection`;
  return link && `${link.label} to use PII detection`;
}

/** The model needs a plan, a licence or a word with us: the way to it, and the simple check. */
function UnavailableDialog({
  asked,
  unavailable: { reason, howToEnable, upgrade, link },
  simpleCheck,
  readSimpleCheckAgain,
}: {
  asked: AskedNow;
  unavailable: EvaluatorUnavailability;
  simpleCheck: SimpleCheck | undefined;
  /** Set where the terms that say whether the simple check runs here could not be read. */
  readSimpleCheckAgain: (() => void) | undefined;
}) {
  const host = useMonitorHost();
  const { askAdmin, titled, ...plan } = usePlanUpgrade();
  const title = asked.pending.isOn ? wayTitleOf({ upgrade, link, titled }) : undefined;
  // A title that says what to do leaves only the reason, which "needs a plan" repeats.
  const belowTitle = upgrade ? "" : reason;
  const why = upgrade ? reason : `${reason} ${howToEnable}`;
  const offered = simpleCheck ? PII_SIMPLE_CHECK_OFFER : why;
  const says = title ? belowTitle : offered;
  const told = upgrade && askAdmin ? `${says} ${askAdmin}`.trim() : says;
  const text = readSimpleCheckAgain ? `${told} ${PII_SIMPLE_CHECK_UNREAD}`.trim() : told;
  const other = readSimpleCheckAgain
    ? { label: "Try again", onClick: readSimpleCheckAgain, "data-testid": "pii-read-terms-again" }
    : simpleCheck;
  const planPage = askAdmin
    ? undefined
    : {
        ...plan,
        onActivate: asked.close,
        onNavigate: ({ href }: { href: string }) => host.navigate(href),
      };
  const way = upgrade ? planPage : link;
  return (
    <PriceDialog
      asked={asked}
      {...(title && { title })}
      {...(text && { description: text })}
      {...(way
        ? { primaryAction: way, ...(other && { secondaryActions: [other] }) }
        : other && { primaryAction: other })}
    />
  );
}

/** The price, then what the simple check leaves out, as two paragraphs. */
function PriceOrSimpleCheck({ price }: { price: string }) {
  return (
    <>
      <Text as="span" display="block">
        {price}
      </Text>
      <Text as="span" display="block" marginTop={2}>
        {PII_SIMPLE_CHECK_INSTEAD}
      </Text>
    </>
  );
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
  simpleCheck,
  terms,
}: {
  projectId: string;
  isReady: boolean;
  asked: AskedNow;
  simpleCheck: SimpleCheck | undefined;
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
        simpleCheck={simpleCheck}
        accepts={terms}
      />
    );
  }
  return <AskAnAdminDialog asked={asked} simpleCheck={simpleCheck} />;
}

function AskAnAdminDialog({
  asked,
  simpleCheck,
}: {
  asked: AskedNow;
  simpleCheck: SimpleCheck | undefined;
}) {
  const { currency } = usePiiPriceCurrency();
  const isKnown = currency !== "unknown" && currency !== "loading";
  const price = isKnown ? `${piiDetectionPriceOf(currency)} ` : "";
  const ask = `${price}Ask an organization admin to accept the price.`;
  if (simpleCheck) {
    return (
      <PriceDialog
        asked={asked}
        description={<PriceOrSimpleCheck price={ask} />}
        primaryAction={simpleCheck}
      />
    );
  }
  return (
    <PriceDialog
      asked={asked}
      description={ask}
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
  simpleCheck,
  accepts,
}: {
  isReady: boolean;
  /** The yes is on its way: it can no longer be taken back, so the dialog cannot be closed. */
  isAccepting?: boolean;
  asked: AskedNow;
  simpleCheck?: SimpleCheck | undefined;
  /** The terms the yes starts, where it also accepts the price for the whole organization. */
  accepts?: MonitorPiiCheckTerms;
}) {
  const { currency, readAgain } = usePiiPriceCurrency();
  if (currency === "unknown") {
    return (
      <PriceDialog
        asked={asked}
        error={{ title: "Couldn't load the price", onRetry: readAgain }}
        {...(simpleCheck && { secondaryActions: [simpleCheck] })}
      />
    );
  }
  const isWaiting = currency === "loading";
  const quote = isWaiting ? "Loading price" : quoteOf({ currency, accepts });
  return (
    <PriceDialog
      asked={asked}
      busy={isAccepting}
      description={simpleCheck ? <PriceOrSimpleCheck price={quote} /> : quote}
      {...(simpleCheck && { secondaryActions: [simpleCheck] })}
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
  title = asked.pending.isOn ? "Confirm the price of PII detection?" : "Switch on PII detection?",
  ...rest
}: { asked: AskedNow; title?: string } & Pick<
  Parameters<typeof Dialog>[0],
  "busy" | "description" | "error" | "primaryAction" | "secondaryActions"
>) {
  return (
    <Dialog open onClose={asked.close} title={title} data-testid="pii-price-dialog" {...rest} />
  );
}
