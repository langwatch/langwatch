/**
 * `GET /api/share/picture?sig=` - an outside picture a share page shows, for a viewer who may
 * hold no session. Share answers only while the link the seal names is live; stored-object
 * relays the picture behind the egress fence.
 */
import { publicRoute } from "@langwatch/api/access";
import {
  callerAddressContext,
  defineRestRouter,
  MANAGEMENT_API_VERSION,
} from "@langwatch/api/rest";
import { moduleApi } from "@langwatch/module";
import { type SharePictureRequest, sharePictureQuerySchema } from "@langwatch/share-contract";

/** The one operation the picture door reaches. */
interface SharePictureApi {
  proxyPicture(input: SharePictureRequest & { callerAddress: string | null }): Promise<Response>;
}

const SharePictureApi = moduleApi<SharePictureApi>()("share");

export const sharePictureRest = defineRestRouter(SharePictureApi)
  .withNamespace("share")
  .withVersion(MANAGEMENT_API_VERSION)
  .withAddressing("literal", { v1Twin: false })
  .withCredential("browser")
  .get("/api/share/picture", "proxySharePicture")
  .withQuery(sharePictureQuerySchema)
  .withAccess(
    publicRoute({
      reason:
        "signed URL: the seal names one outside address and one share link, and lapses within " +
        "the hour; every ask is counted per link and per network address before the link is " +
        "read, and every address is still fenced by the SSRF egress policy",
    }),
  )
  .withMiddlewareContext(callerAddressContext)
  .withResponse("forwarded", {
    produces: ["image/*", "application/json"],
    because: "A proxy relays whatever status the outside address answered, as main did.",
  })
  .withDocs({ hide: true })
  .handle(async ({ app, input, response }, callerAddress) =>
    response.pass(await app.proxyPicture({ ...input, callerAddress })),
  )
  .build();
