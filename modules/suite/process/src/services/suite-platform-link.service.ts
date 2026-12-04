import { suitePath, type SuiteKind } from "@langwatch/suite-contract";

import { suitePlatformUrl } from "../rules/suite-platform-url.rules.ts";

/** A suite's platform address in Agent Testing (main's `suitePlatformPath`). */
export class SuitePlatformLinkService {
  static create(input: { publicBaseUrl: string | undefined }): SuitePlatformLinkService {
    return new SuitePlatformLinkService(input);
  }

  readonly #publicBaseUrl: string | undefined;

  private constructor(input: { publicBaseUrl: string | undefined }) {
    this.#publicBaseUrl = input.publicBaseUrl;
  }

  suiteUrl(input: { projectSlug: string; slug: string; kind: SuiteKind }): string {
    if (this.#publicBaseUrl === undefined) {
      throw new Error(
        "The suite REST families were asked for a platform link, but this deployment named no public base URL",
      );
    }

    return suitePlatformUrl({
      publicBaseUrl: this.#publicBaseUrl,
      projectSlug: input.projectSlug,
      path: suitePath({ slug: input.slug, kind: input.kind }),
    });
  }
}
