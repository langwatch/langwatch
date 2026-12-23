@unit
Feature: The MCP server sends the API key only to the LangWatch endpoint
  As someone running the LangWatch MCP server with my API key
  I want a redirect to another host never to receive my key
  So that a misconfigured or hostile endpoint cannot collect it

  Scenario: A redirect on the same origin is followed with the API key
    Given the LangWatch endpoint redirects a request to another path on the same origin
    When an MCP tool calls the LangWatch API
    Then the redirected request carries the API key

  Scenario: A redirect to another origin is followed without the API key
    Given the LangWatch endpoint redirects a request to another host
    When an MCP tool calls the LangWatch API
    Then the request to the other host does not carry the API key

  Scenario: A request body is never sent to another origin
    Given the LangWatch endpoint answers a POST with a 307 redirect to another host
    When an MCP tool calls the LangWatch API
    Then no request goes to the other host
    And the call fails with the code "cross_origin_redirect_refused"

  Scenario: A redirect to a target that is not HTTP is refused
    Given the LangWatch endpoint redirects to a data: URL
    When an MCP tool calls the LangWatch API
    Then the call fails with the code "invalid_redirect"

  Scenario: A POST redirected to a GET drops its body and body headers
    Given the LangWatch endpoint answers a POST with a 302 redirect on the same origin
    When an MCP tool calls the LangWatch API
    Then the redirected request is a GET with no body and no Content-Type

  Scenario: Each redirect response is released before the next hop
    Given the LangWatch endpoint redirects with a response body
    When an MCP tool calls the LangWatch API
    Then that redirect's body is cancelled, not left open

  Scenario: A request that keeps redirecting stops
    Given the LangWatch endpoint redirects every request
    When an MCP tool calls the LangWatch API
    Then the call fails with the code "too_many_redirects" after a bounded number of hops
