/**
 * Topic's answer to the port its screen declares: every method projects a
 * `@langwatch/browser-host` host service, so the module mounts it, not the
 * application. ARCHITECTURE.md §10.1.
 */

import {
  useUiHostServices,
  useUiScope,
  type UiFeedback,
} from "@langwatch/browser-host/capabilities";
import { useMemo, type ReactNode } from "react";

import {
  TopicHostApi,
  TopicHostProvider,
  type TopicFailureNotice,
  type TopicHostProject,
  type TopicSuccessNotice,
} from "../model/topic-host.ts";

class HostServiceTopicHost extends TopicHostApi {
  constructor(
    private readonly deps: {
      projectId: string | undefined;
      projectSlug: string | undefined;
      feedback: UiFeedback;
    },
  ) {
    super();
  }

  project(): TopicHostProject | undefined {
    return this.deps.projectId ? { id: this.deps.projectId, slug: this.deps.projectSlug } : void 0;
  }

  succeeded(notice: TopicSuccessNotice): void {
    this.deps.feedback.succeeded(notice);
  }

  warned(notice: TopicSuccessNotice): void {
    this.deps.feedback.warned(notice);
  }

  informed(notice: TopicSuccessNotice): void {
    this.deps.feedback.informed(notice);
  }

  failed(failure: TopicFailureNotice): void {
    this.deps.feedback.failed(failure);
  }
}

/**
 * The mount the declaration names: one provider above the routed tree, so a
 * peer's screen reading this port finds it too. Default-exported because that
 * is what `mounts.load` resolves.
 */
export default function TopicHostMount({ children }: { children?: ReactNode }) {
  const { feedback } = useUiHostServices();
  const scope = useUiScope();
  const { projectId } = scope.activeScope();
  const projectSlug = scope.scopeHost()?.project()?.slug;
  const host = useMemo(
    () => new HostServiceTopicHost({ projectId: projectId ?? void 0, projectSlug, feedback }),
    [projectId, projectSlug, feedback],
  );
  return <TopicHostProvider value={host}>{children}</TopicHostProvider>;
}
