/**
 * Switching PII detection on: its price and the button, or why it cannot run for this project.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { Dialog } from "@langwatch/design-system/dialog";

import type { usePiiPriceConfirm } from "../../behavior/use-pii-price-confirm.ts";
import { usePiiModelUnavailability } from "../../behavior/use-pii-redaction.ts";
import { PII_DETECTION_PRICE } from "../../model/pii-price-words.ts";

type Asked = Pick<ReturnType<typeof usePiiPriceConfirm>, "isAsking" | "confirm" | "close">;

export function PiiPriceDialog({ projectId, asked }: { projectId: string; asked: Asked }) {
  if (!asked.isAsking) return null;
  return <OpenPiiPriceDialog projectId={projectId} asked={asked} />;
}

function OpenPiiPriceDialog({ projectId, asked }: { projectId: string; asked: Asked }) {
  const unavailable = usePiiModelUnavailability({ projectId, enabled: true });
  return (
    <Dialog
      open
      onClose={asked.close}
      title={unavailable ? "PII detection cannot run here" : "Switch on PII detection?"}
      description={
        unavailable ? `${unavailable.reason} ${unavailable.howToEnable}` : PII_DETECTION_PRICE
      }
      {...(unavailable
        ? {}
        : {
            primaryAction: {
              label: "Switch on",
              onClick: asked.confirm,
              "data-testid": "pii-switch-on",
            },
          })}
      data-testid="pii-price-dialog"
    />
  );
}
