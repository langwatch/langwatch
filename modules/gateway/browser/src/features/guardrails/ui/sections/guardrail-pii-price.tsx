/** "Confirm price" on a guardrail that runs PII detection without a yes to its price. */
import { useLent } from "@langwatch/browser-host/lent";
import { Box } from "@langwatch/design-system/primitives";
import { PiiPriceConfirmToken } from "@langwatch/monitor-client";
import { Suspense } from "react";

import { useConfirmGuardrailPiiPrice } from "../../behavior/use-guardrail-pii-price.tsx";

export function GuardrailPiiPrice({
  projectId,
  guardrail,
}: {
  projectId: string;
  guardrail: { id: string; name: string };
}) {
  const Confirm = useLent(PiiPriceConfirmToken);
  const confirmPiiPrice = useConfirmGuardrailPiiPrice({ projectId });
  if (!Confirm) return null;
  return (
    <Box marginTop={1}>
      <Suspense fallback={null}>
        <Confirm
          projectId={projectId}
          name={guardrail.name}
          onConfirm={() => confirmPiiPrice(guardrail.id)}
        />
      </Suspense>
    </Box>
  );
}
