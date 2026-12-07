import {
  batchRunPath,
  scenarioEditorPath,
  scenarioRunPath,
  scenarioSetPath,
} from "@langwatch/suite-contract";

import { scenarioPlatformUrl } from "../rules/scenario-platform-url.rules.ts";

/** The platform's own links into Agent Testing (main's `platform-path.ts`). */
export class ScenarioPlatformLinkService {
  static create(input: { publicBaseUrl: string | undefined }): ScenarioPlatformLinkService {
    return new ScenarioPlatformLinkService(input);
  }

  readonly #publicBaseUrl: string | undefined;

  private constructor(input: { publicBaseUrl: string | undefined }) {
    this.#publicBaseUrl = input.publicBaseUrl;
  }

  resourceUrl(input: {
    projectSlug: string;
    resource: { scenarioId: string } | { scenarioRunId: string };
  }): string {
    const path =
      "scenarioRunId" in input.resource
        ? scenarioRunPath({ scenarioRunId: input.resource.scenarioRunId })
        : scenarioEditorPath({ scenarioId: input.resource.scenarioId });

    return this.#url({ projectSlug: input.projectSlug, path });
  }

  scenarioSetUrl(input: { projectSlug: string; scenarioSetId: string }): string {
    return this.#url({
      projectSlug: input.projectSlug,
      path: scenarioSetPath({ scenarioSetId: input.scenarioSetId }),
    });
  }

  batchRunUrl(input: { projectSlug: string; scenarioSetId: string; batchRunId: string }): string {
    return this.#url({
      projectSlug: input.projectSlug,
      path: batchRunPath({ scenarioSetId: input.scenarioSetId, batchRunId: input.batchRunId }),
    });
  }

  #url(input: { projectSlug: string; path: string }): string {
    if (this.#publicBaseUrl === undefined) {
      throw new Error(
        "The scenario REST families were asked for a platform link, but this deployment named no public base URL",
      );
    }

    return scenarioPlatformUrl({ publicBaseUrl: this.#publicBaseUrl, ...input });
  }
}
