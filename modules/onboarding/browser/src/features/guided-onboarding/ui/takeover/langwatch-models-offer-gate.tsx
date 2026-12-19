/**
 * Hands its children the LangWatch Models offer. A self-hosted install never reads the flags, so
 * the screens render with no flag client at all there, exactly as before the offer existed.
 * @see specs/features/onboarding/guided-welcome-takeover.feature
 */
import { useUiDeployment } from "@langwatch/browser-host/capabilities";
import type { ReactNode } from "react";

import {
  type LangwatchModelsOffer,
  NOT_OFFERED,
  useLangwatchModelsOffer,
} from "../../behavior/use-langwatch-models-offer.ts";

function OfferReader({
  organizationId,
  children,
}: {
  organizationId: string;
  children: (offer: LangwatchModelsOffer) => ReactNode;
}) {
  return <>{children(useLangwatchModelsOffer({ organizationId }))}</>;
}

export function LangwatchModelsOfferGate({
  organizationId,
  children,
}: {
  organizationId: string;
  children: (offer: LangwatchModelsOffer) => ReactNode;
}) {
  const { isSaaS } = useUiDeployment();
  if (!isSaaS) return <>{children(NOT_OFFERED)}</>;
  return <OfferReader organizationId={organizationId}>{children}</OfferReader>;
}
