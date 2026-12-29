import { Banner, BannerAction } from "@langwatch/design-system/banner";
import type { LegacyKeyRefusalNoticeProps } from "@langwatch/project-contract";

import { useLegacyKeyNotice } from "../../behavior/use-legacy-key-notice.ts";

/**
 * Tells the owner of a personal project, once, that its own old key was refused, and how to
 * replace it. Nothing for anyone else, or once closed or the key revoked (ADR-002).
 */
export function LegacyKeyRefusalNotice({ projectId, onCreateKey }: LegacyKeyRefusalNoticeProps) {
  const notice = useLegacyKeyNotice({ projectId });
  if (!notice.due) return null;

  return (
    <Banner
      status="warning"
      title="This project's old key was refused"
      action={<BannerAction onClick={onCreateKey}>Create a personal key</BannerAction>}
      onDismiss={notice.close}
      data-testid="legacy-key-refusal-notice"
    >
      A personal project's own key can only send traces, logs, metrics and tracked events. Scenario
      runs, experiments and prompts sent with it were refused, so they are not in LangWatch. Create
      a personal key and use it instead.
    </Banner>
  );
}

export default LegacyKeyRefusalNotice;
