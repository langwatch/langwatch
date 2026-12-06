import { type ProjectNavigation, projectNavigation } from "@langwatch/project-contract";
import { useMemo } from "react";

import { useNavigationHost } from "../../../model/navigation-host.ts";
import type { Command } from "../model/command-bar-types.ts";
import {
  filterCommandsByProjectNavigation,
  topLevelNavigationCommands,
} from "../model/command-catalogue.ts";

/**
 * The navigation commands offered on an empty bar, without the sections this project's
 * navigation hides.
 */
export function useTopLevelNavigationCommands(): Command[] {
  const navigation = useCommandProjectNavigation();

  return useMemo(
    () => filterCommandsByProjectNavigation({ commands: topLevelNavigationCommands, navigation }),
    [navigation],
  );
}

/**
 * What the current project's navigation shows; an organization page holds no project and
 * keeps all.
 */
export function useCommandProjectNavigation(): ProjectNavigation {
  const kind = useNavigationHost().project()?.kind;
  return useMemo(() => projectNavigation(kind), [kind]);
}
