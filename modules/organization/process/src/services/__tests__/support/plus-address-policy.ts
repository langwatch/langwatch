/** The plus-address rule over an empty allowlist, on Cloud: a plain address passes unread. */
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";

import { MemoryPlusAddressDomainRepository } from "../../../repositories/memory/memory.plus-address-domain.repository.ts";
import { PlusAddressPolicyService } from "../../plus-address-policy.service.ts";

export function plusAddressPolicyOnCloud(): PlusAddressPolicyService {
  return PlusAddressPolicyService.create({
    allowlist: MemoryPlusAddressDomainRepository.create(),
    accounts: createApiFixture<UserApi>({}, "UserApi"),
    licensing: createApiFixture<LicensingApi>(
      { getPlatformSsoLicence: async () => "licensed" },
      "LicensingApi",
    ),
    allowedDomains: [],
    adminEmails: [],
  });
}
