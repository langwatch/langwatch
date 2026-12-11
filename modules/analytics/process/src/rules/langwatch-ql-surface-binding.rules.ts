import {
  isLangWatchQLTimeZoneParameterType,
  LWQL_DEFAULT_TIME_ZONE,
  LWQL_TIME_ZONE_PARAMETER,
  readLangWatchQLTimeZone,
} from "@langwatch/analytics-contract";

import { bindListParameters, mistypedListParameters } from "./langwatch-ql-reserved-lists.rules.ts";
import type { LangWatchQLParameter } from "./langwatch-ql-validation-shape.rules.ts";

/** The declared surface names (lists and time zone) whose type the surface cannot bind. */
export function mistypedSurfaceParameters(declared: readonly LangWatchQLParameter[]): string[] {
  return [...mistypedListParameters(declared), ...mistypedTimeZoneParameter(declared)];
}

/** The values the surface binds: each declared list it has, and the declared time zone. */
export function bindSurfaceParameters({
  declared,
  lists,
  timeZone,
}: {
  declared: readonly LangWatchQLParameter[];
  lists: Readonly<{ sources: readonly string[]; projects: readonly string[] }> | undefined;
  timeZone: string | undefined;
}): { followsSources: boolean; bound: Readonly<Record<string, string | readonly string[]>> } {
  const { followsSources, bound } = bindListParameters({ declared, lists });
  return { followsSources, bound: { ...bound, ...bindTimeZone({ declared, timeZone }) } };
}

/** The zone a statement declaring the time zone is bound to: the surface's when known, else UTC. */
function bindTimeZone({
  declared,
  timeZone,
}: {
  declared: readonly LangWatchQLParameter[];
  timeZone: string | undefined;
}): Readonly<Record<string, string>> {
  const declaresTimeZone = declared.some(
    (parameter) => parameter.name === LWQL_TIME_ZONE_PARAMETER,
  );

  if (!declaresTimeZone) return {};
  const zone = readLangWatchQLTimeZone(timeZone ?? LWQL_DEFAULT_TIME_ZONE);

  return {
    [LWQL_TIME_ZONE_PARAMETER]: zone.kind === "known" ? zone.timeZone : LWQL_DEFAULT_TIME_ZONE,
  };
}

/** The declared time-zone name when its type is not `String`. */
function mistypedTimeZoneParameter(declared: readonly LangWatchQLParameter[]): string[] {
  return declared
    .filter(
      (parameter) =>
        parameter.name === LWQL_TIME_ZONE_PARAMETER &&
        !isLangWatchQLTimeZoneParameterType(parameter.type),
    )
    .map((parameter) => parameter.name);
}
