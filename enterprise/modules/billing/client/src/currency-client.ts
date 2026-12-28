/** The currency an organization is billed in, for screens billing does not own. */

import { type ContractApiMap, createModuleApi, type ModuleApi } from "@langwatch/api/web";
import type { currencyTrpc } from "@langwatch/enterprise-billing-contract";

type CurrencyApiMap = ContractApiMap<typeof currencyTrpc>;

export const currencyClient: ModuleApi<CurrencyApiMap> = createModuleApi<CurrencyApiMap>();
