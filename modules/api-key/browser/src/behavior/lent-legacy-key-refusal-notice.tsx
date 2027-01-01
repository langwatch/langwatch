/** Project's notice that its own old key was refused, drawn as project lends it (§10.1). */

import { Lent } from "@langwatch/browser-host/lent";
import { LegacyKeyRefusalNoticeToken } from "@langwatch/project-client";
import type { LegacyKeyRefusalNoticeProps } from "@langwatch/project-contract";

export function LegacyKeyRefusalNotice(props: LegacyKeyRefusalNoticeProps) {
  return <Lent of={LegacyKeyRefusalNoticeToken} props={props} />;
}
