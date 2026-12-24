/**
 * `GET /api/image-proxy?url=` - a picture at an outside address, fetched behind the egress fence
 * with stored-object's read headers. Only a signed-in browser reaches it, counted per user; a
 * share page's viewer asks share's picture route instead.
 */
import { anyAuthenticated } from "@langwatch/api/access";
import { defineRestRouter, MANAGEMENT_API_VERSION } from "@langwatch/api/rest";
import { moduleApi } from "@langwatch/module";
import { resolveRequestBound } from "@langwatch/plans";
import { type ImageProxyRequest, imageProxyQuerySchema } from "@langwatch/stored-object-contract";

/** The one operation the proxy door reaches. */
interface StoredObjectImageProxyApi {
  proxyImage(input: ImageProxyRequest): Promise<Response>;
}

/** A dataset page shows up to 100 rows of pictures, and the browser keeps each for a year. */
const IMAGE_PROXY_ASKS_PER_USER_PER_MINUTE = resolveRequestBound("imageProxyAsksPerMinute", "FREE");

const StoredObjectImageProxyApi = moduleApi<StoredObjectImageProxyApi>()("stored-object");

export const storedObjectImageProxyRest = defineRestRouter(StoredObjectImageProxyApi)
  .withNamespace("image-proxy")
  .withVersion(MANAGEMENT_API_VERSION)
  .withAddressing("literal", { v1Twin: false })
  .withCredential("browser")

  .get("/api/image-proxy", "proxyExternalImage")
  .withQuery(imageProxyQuerySchema)
  .sendsToUrl({ when: () => true })
  .withAccess(
    anyAuthenticated({
      reason:
        "the address names no project or organization, so a signed-in session is the whole gate; " +
        "every address is still fenced by the SSRF egress policy",
    }),
  )
  .withRateLimit({ requests: IMAGE_PROXY_ASKS_PER_USER_PER_MINUTE, seconds: 60 })
  .withResponse("forwarded", {
    produces: ["image/*", "application/json"],
    because: "A proxy relays whatever status the outside address answered, as main did.",
  })
  .withDocs({ hide: true })
  .handle(async ({ app, input, response }) => response.pass(await app.proxyImage(input)))
  .build();
