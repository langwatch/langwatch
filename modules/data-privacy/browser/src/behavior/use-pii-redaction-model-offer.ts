/**
 * The Strict offer for this page: see piiRedactionModelOfferOf. Not yet answered reads as off,
 * so it never flashes.
 */

import { useUiDeployment } from "@langwatch/browser-host/capabilities";
import { useUiFlags } from "@langwatch/browser-host/feature-flag";
import type { PiiModelFinancing } from "@langwatch/data-privacy-contract";
import { FrontendFlags } from "@langwatch/feature-flag-contract";

import { useDataPrivacyHost } from "../model/data-privacy-host.ts";
import { stoppedUntilDay } from "../model/pii-financing-consent.ts";
import {
  type PiiRedactionModelOffer,
  piiRedactionModelOfferOf,
} from "../model/pii-redaction-level-offer.ts";

export function usePiiRedactionModelOffer({
  financing,
  rulesHidingNames,
}: {
  /** Once ended, an admin accepted paying: the free list no longer prices the model at nothing. */
  financing: PiiModelFinancing | undefined;
  /** At 0, self-hosted without a license, no rule can start hiding names. */
  rulesHidingNames: number | undefined;
}): PiiRedactionModelOffer {
  const flags = useUiFlags();
  const { isSaaS } = useUiDeployment();
  const host = useDataPrivacyHost();
  return piiRedactionModelOfferOf({
    licence: host.licence(),
    mayManageLicence: host.mayManageLicence(),
    rulesHidingNames,
    isSaaS,
    modelFlag: flags.flag(FrontendFlags.release_pii_redaction_model_enabled),
    freeFlag:
      financing?.kind !== "ended" &&
      flags.flag(FrontendFlags.release_pii_redaction_model_free) === true,
    stoppedUntil: stoppedUntilDay(financing),
    splitFlag: flags.flag(FrontendFlags.release_pii_redaction_model_split_enabled) === true,
    currency: host.billingCurrency(),
    readPrice: () => host.refreshBillingCurrency(),
  });
}
