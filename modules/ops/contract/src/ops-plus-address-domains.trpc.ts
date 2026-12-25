/**
 * The Ops ceremony for the plus-address allowlist: ask for a challenge, then send the signed
 * change. Both need `ops:manage`; the list itself is organization's `plusAddressDomains.find`.
 */
import { defineTrpcContract } from "@langwatch/module";
import {
  plusAddressDomainDecisionSchema,
  plusAddressDomainsChangedSchema,
} from "@langwatch/organization-contract";

import {
  opsPlusAddressDomainCeremonySchema,
  opsPlusAddressDomainSignedDecisionSchema,
} from "./ops-plus-address-domains.ts";

export const opsPlusAddressDomainsTrpc = defineTrpcContract("opsPlusAddressDomains")
  .mutation("options")
  .withInput(plusAddressDomainDecisionSchema)
  .withOutput(opsPlusAddressDomainCeremonySchema)

  .mutation("decide")
  .withInput(opsPlusAddressDomainSignedDecisionSchema)
  .withOutput(plusAddressDomainsChangedSchema)
  .build();
