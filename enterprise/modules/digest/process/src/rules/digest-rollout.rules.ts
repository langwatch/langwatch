// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/** Which organizations the weekly send goes to while it rolls out (ADR-006). */

/** The operator's switch: armed, and limited to the listed organizations when a list is set. */
export type DigestArmedSwitch = Readonly<{
  armed: boolean;
  organizationIds: readonly string[] | null;
}>;

/**
 * Whether the weekly send goes to this organization: never while disarmed, to every one when
 * armed with no list, and to the listed ones alone otherwise.
 */
export function armedFor({
  settings,
  organizationId,
}: {
  settings: DigestArmedSwitch;
  organizationId: string;
}): boolean {
  if (!settings.armed) return false;
  return settings.organizationIds === null || settings.organizationIds.includes(organizationId);
}
