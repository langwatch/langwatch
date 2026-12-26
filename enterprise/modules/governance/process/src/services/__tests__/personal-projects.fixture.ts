// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { AuthzApi } from "@langwatch/authz-contract";

/** Personal projects by id, each with the ids that read as its owner: the person and her own key. */
export type PersonalProjects = Readonly<Record<string, readonly string[]>>;

/** An admin and her or his own key, who look inside while overseer access is on. */
const OVERSEERS: readonly string[] = ["adam", "key-adam", "ada", "key-ada"];

/** Authz's answer for these personal projects; `closed`: overseer access is off. */
function closedPersonalProjects({
  personal = {},
  closed = false,
}: {
  personal?: PersonalProjects | undefined;
  closed?: boolean | undefined;
} = {}): AuthzApi["findClosedPersonalProjects"] {
  return async ({ asker, projectIds }) => {
    const askerId = "id" in asker ? asker.id : "";
    const others = projectIds.filter((id) => personal[id]?.includes(askerId) === false);
    return new Set(!closed && OVERSEERS.includes(askerId) ? [] : others);
  };
}

/** The looks a reader records, as authz is asked to; none is judged here. */
export type RecordedLooks = Parameters<AuthzApi["recordPersonalProjectLooks"]>[0][];

/** Both questions the governance readers ask authz, keeping each look they record in `looks`. */
export function personalProjectsAuthz({
  looks = [],
  ...state
}: Parameters<typeof closedPersonalProjects>[0] & { looks?: RecordedLooks | undefined } = {}): Pick<
  AuthzApi,
  "findClosedPersonalProjects" | "recordPersonalProjectLooks"
> {
  return {
    findClosedPersonalProjects: closedPersonalProjects(state),
    recordPersonalProjectLooks: async (look) => {
      looks.push(look);
    },
  };
}
