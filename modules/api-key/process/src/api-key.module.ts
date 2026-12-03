import type { ApiKeyApi } from "@langwatch/api-key-contract";
import {
  keyCredentialOfDoor,
  organizationCredentialOfRequest,
  principalOfCredential,
  projectCredentialOfRequest,
} from "@langwatch/api/rest";
import { defineProcessModule, type PublishedProcessModule } from "@langwatch/process";
import { defineMigrationStep } from "@langwatch/upgrade/step";

import { ApiKeyModule } from "./app/api-key.app.ts";
import { apiKeyChannels } from "./channels/api-key-channels.registry.ts";
import { apiKeyEventing } from "./eventing/api-key.pipeline.ts";
import { docsPlaygroundRevocationEventing } from "./eventing/docs-playground-revocation.pipeline.ts";
import { apiKeyRepositories } from "./repositories/api-key-repositories.registry.ts";
import {
  RevokedSystemKeyGrantSweepService,
  revokedKeyGrantSweepReportSchema,
} from "./services/revoked-system-key-grant-sweep.service.ts";
import { apiKeyDocsSessionRest } from "./transport/api-key-docs-session.rest.ts";
import { apiKeyOrganizationsRest } from "./transport/api-key-organizations.rest.ts";
import { apiKeyProjectsRest } from "./transport/api-key-projects.rest.ts";
import { apiKeyRest } from "./transport/api-key.rest.ts";
import { apiKeyTrpcTransport } from "./transport/api-key.trpc.ts";
import { signingKeyTrpcTransport } from "./transport/signing-key.trpc.ts";

/**
 * The whole module, declared. Every call answers something already
 * installable, so there is no build step to forget. What the process must
 * hand it is read off `ApiKeyModule.create` and the repository registry.
 */
export const apiKeyProcessModule: PublishedProcessModule<"api-key", ApiKeyApi> =
  defineProcessModule("api-key")
    .withRepositories(apiKeyRepositories)
    .withChannels(apiKeyChannels)
    .withApi(ApiKeyModule)
    .withTransports(
      apiKeyRest,
      apiKeyProjectsRest,
      apiKeyOrganizationsRest,
      apiKeyDocsSessionRest,
      apiKeyTrpcTransport,
      signingKeyTrpcTransport,
    )
    // The credential itself, not just its holder: two of these routes ask whether
    // the KEY may act organization-wide as well as whether the member may, so a
    // narrowed key cannot borrow the reach of whoever created it.
    .provideMiddlewareContext({
      apiKeyRestCredential: (request) => {
        const credential = organizationCredentialOfRequest(request);

        return { apiKeyId: credential.apiKeyId, userId: credential.userId };
      },
      apiKeyIngestionCaller: (request) => {
        const credential = projectCredentialOfRequest(request);

        return {
          principal: principalOfCredential(credential),
          organizationId:
            credential.type === "legacyProjectKey"
              ? credential.project.organizationId
              : credential.organizationId,
        };
      },
      docsSessionPresentedKey: (request) => ({
        apiKeyId: keyCredentialOfDoor({ door: "project", request }).apiKeyId,
      }),
    })
    .withEventing(apiKeyEventing)
    .withEventing(docsPlaygroundRevocationEventing)
    .withMigrations(({ dependencies, repositories }) => [
      defineMigrationStep({
        id: "api-key:release-grants-of-revoked-system-keys",
        kind: "data",
        mode: "background",
        description:
          "Removes the access grants still held by revoked Langy session, agent sandbox and workflow run keys.",
        // An old worker's hourly sweep still revokes without releasing, so it must be gone first.
        needsOldWritersGone: true,
        run: async ({ checkpoint, dryRun, signal }) => {
          const resumed = revokedKeyGrantSweepReportSchema.safeParse(checkpoint.resumeFrom);
          return RevokedSystemKeyGrantSweepService.create({
            repository: repositories.apiKeys,
            grants: dependencies.authorization,
          }).releaseLeftGrants({
            from: resumed.success ? resumed.data : null,
            dryRun,
            signal,
            onPage: (report) => checkpoint.save({ report }),
          });
        },
      }),
    ]);
