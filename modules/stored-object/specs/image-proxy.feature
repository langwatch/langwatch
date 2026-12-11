Feature: The image proxy shows a picture from an outside address
  Trace and dataset views show pictures that live on other sites through GET /api/image-proxy?url=,
  fetched behind the deployment's egress fence and answered with main's statuses and bodies.
  Only a signed-in browser reaches it; the app's own pictures send the session cookie.
  A share page's anonymous viewer instead loads each picture from share's own picture route, which
  serves it only while the link is live: stored-object seals each outside address to that one link,
  opens the seal for share, and relays the picture behind the fence; the seal is the credential.

  @integration
  Scenario: the image proxy refuses a caller who is not signed in
    Given a browser with no session
    When it asks the image proxy for an outside address
    Then it answers 401 "unauthorized"
    And the outside address is never fetched

  @integration
  Scenario: the image proxy serves a share's picture at its signed address to a browser with no session
    Given an outside address that answers with a PNG picture
    And the seal the share page was handed for it
    When share's picture route asks stored-object to open and relay that seal
    Then the seal names its link and project
    And it answers 200 with the picture and "private, max-age=31536000"

  @integration
  Scenario: the image proxy refuses a signed address that was altered or has lapsed
    Given a browser with no session
    When it asks the image proxy at a signed address whose seal was altered, or whose hour has passed
    Then it answers 401 "unauthorized"
    And the outside address is never fetched

  @unit
  Scenario: a share's picture seal lapses no later than the share
    Given a share link that expires in ten minutes
    When stored-object seals its page's outside pictures
    Then each seal opens until the link expires and is refused with 401 from then on
    And a link that has already expired gets no seal at all

  @unit
  Scenario: the image proxy limits how often signed addresses are relayed
    Given signed addresses a share page was handed
    When one network address asks for them more than 300 times in a minute
    Or the share's addresses are asked for more than 3000 times in a minute in all
    Then opening the next seal is refused with 429 "image_proxy_rate_limited" and a wait to retry after
    And the outside address is not fetched for it

  @unit
  Scenario: the image proxy signs only outside web addresses it can seal
    Given a peer asking stored-object to sign a share page's addresses
    When it names more than 100 addresses
    Then stored-object refuses the whole request
    When it names an address that is not http or https, or one too long to seal once encoded
    Then that address is left unsigned and the rest are signed

  @unit
  Scenario: the image proxy records the host it fetched from, never the full address
    Given an outside address whose path and query carry private detail
    When a signed-in browser asks the image proxy for it, and the picture is relayed or refused
    Then the proxy logs one line naming the host and the status
    And the line holds neither the path nor the query

  @integration
  Scenario: the image proxy serves a picture with a year-long cache
    Given an outside address that answers with a PNG picture
    When a signed-in browser asks the image proxy for that address
    Then it answers 200 with the picture's own media type and "private, max-age=31536000"
    And the answer carries stored-object's read headers, so the picture cannot run as a page

  @integration
  Scenario: the image proxy refuses a request that names no address
    When a signed-in browser asks the image proxy without a url
    Then it answers 400 with the body {"error":"Missing url"}

  @integration
  Scenario: the image proxy refuses an address that is not a picture
    Given an outside address that answers with an HTML page
    When a signed-in browser asks the image proxy for that address
    Then it answers 400 with the body {"error":"URL does not point to an image"}

  @integration
  Scenario: the image proxy passes on an outside refusal
    Given an outside address that answers 404 Not Found
    When a signed-in browser asks the image proxy for that address
    Then it answers 404 with the body {"error":"Failed to fetch image: Not Found"}

  @integration
  Scenario: the image proxy refuses a picture over the size limit
    Given an outside address that answers with a picture larger than the proxy relays
    When a signed-in browser asks the image proxy for that address
    Then it answers 413 with the body {"error":"Image is too large"}

  @integration
  Scenario: the image proxy answers 500 when the address cannot be reached
    Given an outside address the egress fence refuses
    When a signed-in browser asks the image proxy for that address
    Then it answers 500 with the body {"error":"Failed to fetch image"}

  @integration
  Scenario: the image proxy limits how often one signed-in browser asks
    Given a signed-in browser that has asked the image proxy 300 times this minute
    When it asks the image proxy for an outside address once more
    Then it answers 429 "rate_limited" with a wait to retry after
    And the outside address is not fetched for it
    And another signed-in user is still served
