/**
 * Switching PII detection on: its price and the button, or what the project needs to run it. Where
 * it has no price it asks nothing and goes ahead.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { Dialog } from "@langwatch/design-system/dialog";
import { useEffect, useRef } from "react";

import type { usePiiPriceConfirm } from "../../behavior/use-pii-price-confirm.ts";
import { usePiiPriceCurrency } from "../../behavior/use-pii-price-currency.ts";
import { type PiiModelAccess, usePiiModelAccess } from "../../behavior/use-pii-redaction.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { piiDetectionPriceOf } from "../../model/pii-price-words.ts";

type Asked = Pick<ReturnType<typeof usePiiPriceConfirm>, "pending" | "confirm" | "close">;
type AskedNow = Asked & { pending: NonNullable<Asked["pending"]> };

export function PiiPriceDialog({ projectId, asked }: { projectId: string; asked: Asked }) {
  if (!asked.pending) return null;
  return <OpenPiiPriceDialog projectId={projectId} asked={{ ...asked, pending: asked.pending }} />;
}

function OpenPiiPriceDialog({ projectId, asked }: { projectId: string; asked: AskedNow }) {
  const isPriced = useMonitorHost().isPiiPriced();
  const access = usePiiModelAccess({ projectId, enabled: true });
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
  if (!isPriced) return <SwitchWithoutPrice access={access} confirm={asked.confirm} />;
  return <QuotedPriceDialog access={access} asked={asked} />;
}

/** Nothing to agree to: goes ahead as soon as the model is known to run here. */
function SwitchWithoutPrice({
  access,
  confirm,
}: { access: PiiModelAccess } & Pick<Asked, "confirm">) {
  const hasRun = useRef(false);
  const canRun = access.status === "ready";
  useEffect(() => {
    if (!canRun || hasRun.current) return;
    hasRun.current = true;
    confirm({});
  }, [canRun, confirm]);
  return null;
}

function QuotedPriceDialog({ access, asked }: { access: PiiModelAccess; asked: AskedNow }) {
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
      description={isWaiting ? "Loading price" : piiDetectionPriceOf(currency)}
      primaryAction={{
        label: asked.pending.isOn ? "Confirm price" : "Switch on",
        onClick: () => asked.confirm({ confirmsPiiPrice: true }),
        loading: isWaiting || access.status === "loading",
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
  "description" | "error" | "primaryAction"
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
