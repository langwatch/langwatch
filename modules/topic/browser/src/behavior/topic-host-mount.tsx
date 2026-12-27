/**
 * Topic's answer to the port its screen declares: it projects a
 * `@langwatch/browser-host` host service, so the module mounts it, not the
 * application. ARCHITECTURE.md §10.1.
 */

import { useUiScope } from "@langwatch/browser-host/capabilities";
import { useMemo, type ReactNode } from "react";

import { TopicHostApi, TopicHostProvider, type TopicHostProject } from "../model/topic-host.ts";

class HostServiceTopicHost extends TopicHostApi {
  constructor(
    private readonly deps: { projectId: string | undefined; projectSlug: string | undefined },
  ) {
    super();
  }

  project(): TopicHostProject | undefined {
    return this.deps.projectId ? { id: this.deps.projectId, slug: this.deps.projectSlug } : void 0;
  }
}

/**
 * The mount the declaration names: one provider above the routed tree, so a
 * peer's screen reading this port finds it too. Default-exported because that
 * is what `mounts.load` resolves.
 */
export default function TopicHostMount({ children }: { children?: ReactNode }) {
  const scope = useUiScope();
  const { projectId } = scope.activeScope();
  const projectSlug = scope.scopeHost()?.project()?.slug;
  const host = useMemo(
    () => new HostServiceTopicHost({ projectId: projectId ?? void 0, projectSlug }),
    [projectId, projectSlug],
  );
  return <TopicHostProvider value={host}>{children}</TopicHostProvider>;
}
