/**
 * `GET /api/image-proxy?url=` - a picture at an outside address, fetched behind the egress fence
 * and served with stored-object's read headers, so trace and dataset views can show it.
 * A signed-in browser asks by address; a share page's viewer asks `/signed` with a sealed one.
 */
import { anyAuthenticated, publicRoute } from "@langwatch/api/access";
import {
  callerAddressContext,
  defineRestRouter,
  MANAGEMENT_API_VERSION,
} from "@langwatch/api/rest";
import { moduleApi } from "@langwatch/module";
import {
  type ImageProxyRequest,
  imageProxyQuerySchema,
  type SignedImageProxyRequest,
  signedImageProxyQuerySchema,
} from "@langwatch/stored-object-contract";

/** The operations the proxy door reaches, one per route. */
interface StoredObjectImageProxyApi {
  proxyImage(input: ImageProxyRequest): Promise<Response>;
  proxySignedImage(
    input: SignedImageProxyRequest & { callerAddress: string | null },
  ): Promise<Response>;
}

const RELAYS_UPSTREAM_STATUS = {
  produces: ["image/*", "application/json"],
  because: "A proxy relays whatever status the outside address answered, as main did.",
} as const;

const StoredObjectImageProxyApi = moduleApi<StoredObjectImageProxyApi>()("stored-object");

export const storedObjectImageProxyRest = defineRestRouter(StoredObjectImageProxyApi)
  .withNamespace("image-proxy")
  .withVersion(MANAGEMENT_API_VERSION)
  .withAddressing("literal", { v1Twin: false })
  .withCredential("browser")

  .get("/api/image-proxy", "proxyExternalImage")
  .withQuery(imageProxyQuerySchema)
  .withAccess(
    anyAuthenticated({
      reason:
        "the address names no project or organization, so a signed-in session is the whole gate; " +
        "every address is still fenced by the SSRF egress policy",
    }),
  )
  .withResponse("forwarded", RELAYS_UPSTREAM_STATUS)
  .withDocs({ hide: true })
  .handle(async ({ app, input, response }) => response.pass(await app.proxyImage(input)))

  // The address a share page hands its viewer, who may hold no session.
  .get("/api/image-proxy/signed", "proxySignedExternalImage")
  .withQuery(signedImageProxyQuerySchema)
  .withAccess(
    publicRoute({
      reason:
        "signed URL: the sealed signature names the one outside address and lapses within the " +
        "hour; relays are counted per share and per network address, and every address is " +
        "still fenced by the SSRF egress policy",
    }),
  )
  .withMiddlewareContext(callerAddressContext)
  .withResponse("forwarded", RELAYS_UPSTREAM_STATUS)
  .withDocs({ hide: true })
  .handle(async ({ app, input, response }, callerAddress) =>
    response.pass(await app.proxySignedImage({ ...input, callerAddress })),
  )
  .build();
