/**
 * "Confirm price" as monitor lends it to a peer's list or form, for PII detection that is on there.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import type { PiiPriceConfirmProps } from "@langwatch/monitor-client";

import { usePiiPriceConfirm } from "../../behavior/use-pii-price-confirm.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { ConfirmPiiPrice } from "../elements/confirm-pii-price.tsx";
import { PiiPriceDialog } from "./pii-price-dialog.tsx";

export function PiiPriceConfirm({ projectId, name, onConfirm }: PiiPriceConfirmProps) {
  const isPriced = useMonitorHost().isPiiPriced();
  const price = usePiiPriceConfirm();
  if (!isPriced) return null;
  return (
    <>
      <ConfirmPiiPrice
        name={name}
        onConfirm={() => price.ask({ isPii: true, isOn: true, run: () => onConfirm() })}
      />
      <PiiPriceDialog projectId={projectId} asked={price} />
    </>
  );
}
