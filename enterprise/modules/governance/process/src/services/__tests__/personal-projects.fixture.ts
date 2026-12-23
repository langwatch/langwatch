// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { AuthzApi } from "@langwatch/authz-contract";

/** Personal projects by id, each with the ids that read as its owner: the person and her own key. */
export type PersonalProjects = Readonly<Record<string, readonly string[]>>;

/** Authz's answer for these personal projects; `closed`: overseer access is off. */
export function closedPersonalProjects({
  personal = {},
  closed = false,
}: {
  personal?: PersonalProjects | undefined;
  closed?: boolean | undefined;
} = {}): AuthzApi["findClosedPersonalProjects"] {
  return async ({ asker, projectIds }) => {
    const askerId = "id" in asker ? asker.id : "";
    const others = projectIds.filter((id) => personal[id]?.includes(askerId) === false);
    return new Set(closed ? others : []);
  };
}
