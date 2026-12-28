// Topic-clustering screen's test mount point: host port is an abstract class so a test
// constructs one with the project it needs.

import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { ReactElement } from "react";

import { TopicHostApi, TopicHostProvider, type TopicHostProject } from "./model/topic-host.ts";

export class FakeTopicHost extends TopicHostApi {
  constructor(private readonly options: { project?: TopicHostProject | null } = {}) {
    super();
  }

  project(): TopicHostProject | undefined {
    if (this.options.project === null) return void 0;
    return this.options.project ?? { id: "project-1" };
  }
}

/** Renders the screen inside the Design System's provider and a host. */
export function renderWithTopicHost(
  element: ReactElement,
  host: FakeTopicHost = new FakeTopicHost(),
) {
  return {
    host,
    ...renderWithDesignSystem(<TopicHostProvider value={host}>{element}</TopicHostProvider>),
  };
}
