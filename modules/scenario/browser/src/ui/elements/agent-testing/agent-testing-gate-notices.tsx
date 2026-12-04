import { RestrictedAccess } from "@langwatch/design-system/restricted-access";

/** What a reader without the grant a page needs is shown. */
export function PermissionRequiredNotice({ permission }: { permission: string }) {
  return <RestrictedAccess permission={permission} area="Agent testing" />;
}
