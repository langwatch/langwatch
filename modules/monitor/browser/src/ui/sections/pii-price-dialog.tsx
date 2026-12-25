/**
 * Switching PII detection on: its price and the button, or why it cannot run for this project.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { Dialog } from "@langwatch/design-system/dialog";
import { Text } from "@langwatch/design-system/primitives";

import type { usePiiPriceConfirm } from "../../behavior/use-pii-price-confirm.ts";
import { usePiiModelAccess } from "../../behavior/use-pii-redaction.ts";
import { PII_DETECTION_PRICE, PII_GUARDRAIL_OFF } from "../../model/pii-price-words.ts";

type Asked = Pick<ReturnType<typeof usePiiPriceConfirm>, "pending" | "confirm" | "close">;

export function PiiPriceDialog({ projectId, asked }: { projectId: string; asked: Asked }) {
  if (!asked.pending) return null;
  return <OpenPiiPriceDialog projectId={projectId} asked={{ ...asked, pending: asked.pending }} />;
}

function questionOf({ isOn }: { isOn: boolean | undefined }): string {
  return isOn ? "Confirm the price of PII detection?" : "Switch on PII detection?";
}

function OpenPiiPriceDialog({
  projectId,
  asked,
}: {
  projectId: string;
  asked: Asked & { pending: NonNullable<Asked["pending"]> };
}) {
  const { isOn, isOffGuardrail } = asked.pending;
  const access = usePiiModelAccess({ projectId, enabled: true });
  const unavailable = access.status === "ready" ? access.unavailable : undefined;
  const canAnswer = access.status !== "error" && !unavailable;
  return (
    <Dialog
      open
      onClose={asked.close}
      title={unavailable ? "PII detection cannot run here" : questionOf({ isOn })}
      description={
        unavailable ? `${unavailable.reason} ${unavailable.howToEnable}` : PII_DETECTION_PRICE
      }
      {...(access.status === "error"
        ? { error: { title: "Couldn't check PII detection", onRetry: access.retry } }
        : {})}
      {...(canAnswer
        ? {
            primaryAction: {
              label: isOn ? "Confirm price" : "Switch on",
              onClick: asked.confirm,
              loading: access.status === "loading",
              "data-testid": "pii-switch-on",
            },
          }
        : {})}
      data-testid="pii-price-dialog"
    >
      {isOffGuardrail && <Text textStyle="sm">{PII_GUARDRAIL_OFF}</Text>}
    </Dialog>
  );
}
