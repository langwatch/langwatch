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

  Scenario: A request that keeps redirecting stops
    Given the LangWatch endpoint redirects every request
    When an MCP tool calls the LangWatch API
    Then the call fails with the code "too_many_redirects" after a bounded number of hops
