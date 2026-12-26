/**
 * The save dialog of a judge that detects PII. Its evaluation was not asked for the price, being
 * off or on PII detection already, but a gateway guardrail on the evaluator may start with it.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import type { useEvaluatorVersions } from "../../behavior/use-evaluator-versions.ts";
import { useGatewayGuardrails } from "../../behavior/use-gateway-guardrails.ts";
import { usePiiPriceConfirm } from "../../behavior/use-pii-price-confirm.ts";
import { SaveVersionDialog } from "../blocks/save-version-dialog.tsx";
import { PiiPriceDialog } from "./pii-price-dialog.tsx";

export function SavePiiVersionDialog({
  projectId,
  evaluatorId,
  wasPii,
  versions: { versions, labels },
  onSave,
  ...dialog
}: Parameters<typeof SaveVersionDialog>[0] & {
  projectId: string;
  evaluatorId: string;
  /** Whether the evaluation runs PII detection already. */
  wasPii: boolean;
  versions: ReturnType<typeof useEvaluatorVersions>;
}) {
  const gateway = useGatewayGuardrails({ projectId, enabled: true });
  const piiPrice = usePiiPriceConfirm();
  return (
    <>
      <SaveVersionDialog
        {...dialog}
        onSave={(input) => {
          const movedLabels = input.moveLabel && dialog.label ? [dialog.label] : [];
          const version = { evaluatorId, isPii: true, wasPii, movedLabels, versions, labels };
          piiPrice.ask({ isPii: gateway.mayStartPii(version), run: () => onSave(input) });
        }}
      />
      <PiiPriceDialog projectId={projectId} asked={piiPrice} />
    </>
  );
}
