import { Box } from "@langwatch/design-system/primitives";
import type { LangWatchHostedModel } from "@langwatch/model-provider-contract";
import { Gavel, ShieldCheck, SquareCheckBig, Zap } from "lucide-react";

import { hostedModelColourToken } from "../../model/hosted-model-look.ts";

const ICONS = { instant: Zap, evals: SquareCheckBig, judge: Gavel, pii: ShieldCheck } as const;

/** A model's mark: its own icon in the colour its bars and legend use on the Usage page. */
export function HostedModelIcon({ model }: { model: LangWatchHostedModel }) {
  const Icon = ICONS[model.job];
  return (
    <Box color={hostedModelColourToken({ id: model.id })} display="inline-flex" aria-hidden="true">
      <Icon size={16} />
    </Box>
  );
}
