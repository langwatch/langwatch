/**
 * The public stored-object family, at the dated address it has always carried,
 * with ADR-158 §4's upload routes: create, confirm, and the hidden local PUT.
 */
import { publicRoute } from "@langwatch/api/access";
import { defineRestRouter, ForbiddenError } from "@langwatch/api/rest";
import type { AuthzDeclaredScopeId } from "@langwatch/authorization";
import {
  StoredObjectApi,
  storedObjectParamsSchema,
  storedObjectUploadSignatureSchema,
  storedObjectsConfirmUploadInputSchema,
  storedObjectsConfirmUploadOutputSchema,
  storedObjectsCreateUploadInputSchema,
  storedObjectsCreateUploadOutputSchema,
  storedObjectsDeleteInputSchema,
  storedObjectsDeleteOutputSchema,
  storedObjectsGetInputSchema,
  storedObjectsGetOutputSchema,
  STORED_OBJECT_UPLOADS_PER_MINUTE,
} from "@langwatch/stored-object-contract";
import { z } from "zod";

const STORED_OBJECTS_PUBLIC_API_VERSION = "2026-08-22" as const;

const SIGNED_URL = "signed URL: the sealed signature in the query is the credential";

/** The project a request names, once it is the key's own: another project's key is refused. */
const ownProject = ({
  scope,
  projectId,
}: {
  scope: AuthzDeclaredScopeId | null;
  projectId: string;
}) => {
  if (scope?.tier !== "project" || scope.id !== projectId) {
    throw new ForbiddenError("This key does not reach that project");
  }
  return projectId;
};

export const storedObjectRest = defineRestRouter(StoredObjectApi)
  .withNamespace("stored-objects")
  .withVersion(STORED_OBJECTS_PUBLIC_API_VERSION)

  .post("/uploads", "createStoredObjectUpload")
  .keepsRecords()
  .withAudit("storedObjects.createUpload")
  .withInput(storedObjectsCreateUploadInputSchema)
  .refusedOnAggregate()
  .withCredential("project", { key: true })
  .withPermission("project:update")
  .withRateLimit({ requests: STORED_OBJECT_UPLOADS_PER_MINUTE, seconds: 60 })
  .withOutput(storedObjectsCreateUploadOutputSchema)
  .withDocs({ tags: ["Stored Objects"], summary: "Create a stored-object upload" })
  .handle(async ({ app, input, scope, key }) => {
    const projectId = ownProject({ scope, projectId: input.projectId });
    await app.authorizeContentWrite({ projectId, requester: key });

    return app.createUpload({ ...input, projectId });
  })

  .post("/uploads/:storedObjectId/confirmation", "confirmStoredObjectUpload")
  .keepsRecords()
  .withAudit("storedObjects.confirmUpload")
  .withParams(storedObjectParamsSchema)
  .withInput(storedObjectsConfirmUploadInputSchema.pick({ projectId: true }))
  .refusedOnAggregate()
  .withCredential("project", { key: true })
  .withPermission("project:update")
  .withOutput(storedObjectsConfirmUploadOutputSchema)
  .withDocs({ tags: ["Stored Objects"], summary: "Confirm a stored-object upload" })
  .handle(async ({ app, input, scope, key }) => {
    const projectId = ownProject({ scope, projectId: input.projectId });
    await app.authorizeContentWrite({ projectId, requester: key });

    return app.confirmUpload({ projectId, objectId: input.storedObjectId });
  })

  .put("/uploads/:storedObjectId/content", "putStoredObjectUploadContent")
  .keepsRecords()
  .withoutAudit("signed-URL byte transfer, upload audited at creation")
  .withParams(storedObjectParamsSchema)
  .withQuery(z.object({ sig: storedObjectUploadSignatureSchema }))
  .withRawBody("stream")
  .withAccess(publicRoute({ reason: SIGNED_URL }))
  .withOutput(z.object({ ok: z.literal(true) }))
  .withDocs({ hide: true })
  .handle(async ({ app, input, raw }) => {
    await app.writeUpload({
      objectId: input.storedObjectId,
      signature: input.sig,
      contentLength: undefined,
      body: raw,
    });

    return { ok: true as const };
  })

  // The signed URL `storedObjects.getReadUrl` mints: any backend's bytes, local disk included.
  .get("/:storedObjectId/content", "getStoredObjectContent")
  .withParams(storedObjectParamsSchema)
  .withQuery(z.object({ sig: storedObjectUploadSignatureSchema }))
  .withAccess(publicRoute({ reason: SIGNED_URL }))
  .withResponse("bytes", { produces: "*/*" })
  .methods(["GET", "HEAD"])
  .withDocs({ hide: true })
  .handle(async ({ app, input, response }) => {
    const content = await app.getSignedContent({
      objectId: input.storedObjectId,
      signature: input.sig,
    });

    return response.stream(content.stream, content);
  })

  .get("/:storedObjectId", "getStoredObject")
  .withParams(z.object({ storedObjectId: storedObjectsGetInputSchema.shape.id }))
  .withQuery(storedObjectsGetInputSchema.pick({ projectId: true, audience: true }))
  .withPermission("project:view")
  // The capability downloads the stored bytes.
  .servesContent()
  .withOutput(storedObjectsGetOutputSchema)
  .withDocs({ tags: ["Stored Objects"], summary: "Resolve a fresh stored-object capability" })
  .handle(async ({ app, input, scope }) =>
    app.resolveDelivery({
      id: input.storedObjectId,
      projectId: ownProject({ scope, projectId: input.projectId }),
      audience: input.audience,
    }),
  )

  .delete("/:storedObjectId", "deleteStoredObject")
  .withAudit("storedObjects.delete")
  .withoutConfirmation("Langy keys cannot hold project:manage")
  .withParams(z.object({ storedObjectId: storedObjectsDeleteInputSchema.shape.id }))
  .withInput(storedObjectsDeleteInputSchema.pick({ projectId: true, idempotencyKey: true }))
  .withCredential("project", { key: true })
  .withPermission("project:manage")
  .withOutput(storedObjectsDeleteOutputSchema)
  .withDocs({ tags: ["Stored Objects"], summary: "Delete a stored object" })
  .handle(async ({ app, input, scope, key }) => {
    const projectId = ownProject({ scope, projectId: input.projectId });
    await app.authorizeContentWrite({ projectId, requester: key });

    return app.delete({
      id: input.storedObjectId,
      projectId,
      idempotencyKey: input.idempotencyKey,
    });
  })
  .build();
