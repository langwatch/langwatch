/** The procedures these pages call, from their contracts; same transport and cache as the app. */

import { createModuleApi, type ContractApiMap, type ModuleApi } from "@langwatch/api/web";
import type { notificationTrpc } from "@langwatch/notification-contract";
import type { staffAccessTrpc } from "@langwatch/staff-access-contract";
import type { userTrpc } from "@langwatch/user-contract";

/** The operator's own pages, their notification choice, and this browser's push subscription. */
type StaffAccessApiMap = ContractApiMap<typeof staffAccessTrpc> &
  ContractApiMap<typeof userTrpc> &
  ContractApiMap<typeof notificationTrpc>;

export const staffAccessApi: ModuleApi<StaffAccessApiMap> = createModuleApi<StaffAccessApiMap>();
