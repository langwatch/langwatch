import { RestrictedAccess } from "@langwatch/design-system/restricted-access";

import { isPermissionRefusal, refusedPermissionOf } from "../../model/permission-refusal.ts";

export function PermissionRefusedNotice({ error, detail }: { error: unknown; detail?: string }) {
  if (!isPermissionRefusal(error)) return null;
  return (
    <RestrictedAccess
      area="this panel"
      compact
      detail={detail}
      permission={refusedPermissionOf(error)}
    />
  );
}

export function PermissionRequiredNotice({
  permission,
  detail,
}: {
  permission: string;
  detail?: string;
}) {
  return <RestrictedAccess permission={permission} area="this panel" detail={detail} compact />;
}
