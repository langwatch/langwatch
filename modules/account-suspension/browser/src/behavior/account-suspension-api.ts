/** The account suspension procedures, from the contract; same transport and cache as the app. */

import type { accountSuspensionTrpc } from "@langwatch/account-suspension-contract";
import { createModuleApi, type ContractApiMap, type ModuleApi } from "@langwatch/api/web";

type AccountSuspensionApiMap = ContractApiMap<typeof accountSuspensionTrpc>;

export const accountSuspensionApi: ModuleApi<AccountSuspensionApiMap> =
  createModuleApi<AccountSuspensionApiMap>();
