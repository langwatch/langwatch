import { Box } from "@langwatch/design-system/primitives";
import type { LangWatchHostedModel } from "@langwatch/model-provider-contract";

import { HOSTED_JOB_LOOK, hostedModelColourToken } from "../../model/hosted-model-look.ts";

/** A model's mark: its own icon in the colour its bars and legend use on the Usage page. */
export function HostedModelIcon({ model }: { model: LangWatchHostedModel }) {
  const Icon = HOSTED_JOB_LOOK[model.job].icon;
  return (
    <Box color={hostedModelColourToken({ id: model.id })} display="inline-flex" aria-hidden="true">
      <Icon size={16} />
    </Box>
  );
}
