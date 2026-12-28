Feature: Hosted MCP answers main's root paths on the api process
  Hosted MCP declares a raw HTTP door for main's MCP root paths, so the api process answers
  them over the raw Node request ahead of every route, and closes its sessions at shutdown.
  `/mcp/docs` is the one path that takes no credential: it serves only the docs tools, keeps
  no session, and replaces the docs MCP that langwatch.ai/docs/mcp used to serve.

  @unit
  Scenario: The hosted MCP feature installs from store members and peers alone
    Given the hosted MCP module and fixtures for its peers
    When the api process boots it over store members
    Then its application creates an endpoint that recognises "/mcp"

  @unit
  Scenario: The hosted MCP door mounts on the api process and its health path answers
    Given the api process booted hosted MCP with a raw HTTP host
    When a client requests "/mcp/health"
    Then the endpoint answers 200 with status "ok"

  @unit
  Scenario: An unpublished metadata suffix answers main's JSON 404
    Given the api process booted hosted MCP with a raw HTTP host
    When a client requests "/.well-known/oauth-protected-resource/elsewhere"
    Then the endpoint answers 404 with a JSON body

  @unit
  Scenario: Shutdown closes every hosted MCP session
    Given the hosted MCP door mounted over one endpoint
    When the api process shuts down
    Then the endpoint's sessions are closed once

  @integration
  Scenario: MCP sign-in issues a person-bound, project-capped token with refresh, never a project key
    Given a person approved a project for an MCP client
    When the client exchanges the authorization code
    Then it receives an access token and a refresh token bound to that person and project
    And no project key is issued or stored

  @integration
  Scenario: A refreshed MCP token keeps working; an expired one asks to re-authorise
    Given a client holding an MCP access token and its refresh token
    When it redeems the refresh token
    Then the new access token is served and the spent refresh token is refused
    And an expired access token is answered 401 with a WWW-Authenticate challenge

  @integration
  Scenario: An open MCP session adopts the refreshed token of the same person and project
    Given a client that opened an MCP session with an access token
    When it refreshes and presents the new access token on that session
    Then the session answers the request under the new token
    And a valid token for anyone else is answered 404, as if the session did not exist

  @integration
  Scenario: An MCP bearer issued before this change is refused and re-authorises
    Given a bearer minted when MCP sign-in wrapped a project key
    When a client presents it
    Then the endpoint answers 401 with a WWW-Authenticate challenge
    And the bearer is not resolved to any key

  @unit
  Scenario: A person's MCP session is not offered the organization's ingestion templates
    Given an MCP session opened by a person, capped at one project
    When it lists its tools
    Then no governance ingestion template tool is offered, the OTTL rules included
    And the person's own ingestion-key tools are still offered

  @unit
  Scenario: A person's MCP session is not offered tools that act on the whole organization
    Given an MCP session opened by a person who signed in, capped at one project
    When it lists its tools
    Then platform_get_credits and the project and API key tools are not offered
    And platform_list_models and the project's tools are still offered
    And a session opened with an API key still offers platform_get_credits and the project and API key tools

  @unit
  Scenario: A project key's MCP session is offered only the template reads it can use
    Given an MCP session opened with a project API key, so with no person behind it
    When it lists its tools
    Then the ingestion template list and get tools are offered
    And no template write and no ingestion-key tool is offered, since each needs a signed-in person

  @unit
  Scenario: A hosted session opened with a project key is not offered tools that need another credential
    Given an MCP session opened on the hosted server with a project's own key
    When it lists its tools
    Then the project and API key tools, which take only an organization key, are not offered
    And platform_list_models, whose gateway takes only an API key, is not offered
    And platform_list_insights and platform_get_insight, which read a person's insights, are not offered
    And platform_get_credits and the project's tools are still offered
    And a local server run with an API key still offers every one of them

  @unit
  Scenario: A hosted session's tools run against the session's own project
    Given an MCP session opened on the hosted server for one project
    When one of its tools runs
    Then the tool's configuration names that project, so the project-scoped secret tools can run

  @unit
  Scenario: A signed-in session whose person did not resolve is not offered a key's tools
    Given an MCP session opened with a person's access token
    And the person behind the token did not resolve when the session was built
    When its tools are installed
    Then it is offered the signed-in tool set and no governance tool, never a project key's tools

  @unit
  Scenario: No MCP session is offered a tool that always fails for it
    Given one MCP session opened by a signed-in person, one with a project's own key and one local
    When each lists its tools and calls every one of them
    Then no listed tool reaches a route the API's access policy refuses that kind of caller
    And every tool left out of a session reaches such a route when a local API key calls it
    And the five ingestion template writes are offered to neither session

  @unit
  Scenario: An MCP authorization code is not issued while an operator acts as another member
    Given an operator acting as a member through impersonation on the consent page
    When they approve an MCP client's request
    Then the approval is refused with access_denied before any authorization code is issued

  # --- Session lifetime: a session ends 30 days after it opened or by the client's DELETE, never by a replica ---

  @unit
  Scenario: A session lasts 30 days from when it opened
    Given a session opened by a client
    When the client keeps using it
    Then the session still ends 30 days after it opened

  @unit
  Scenario: Neither use nor a refreshed token extends a session's record
    Given a session record with ten seconds left
    When the session is used and its record is rewritten for a refreshed token
    Then the record still ends within those ten seconds

  @unit
  Scenario: A late rewrite never brings back a session the client ended
    Given a client ended its session with DELETE
    When a rewrite for its refreshed token lands afterwards
    Then the session's record stays removed

  @integration
  Scenario: A session survives the replica that opened it shutting down
    Given a session opened on a replica that is then shut down for a deploy
    When the client's next request reaches the replica that took over
    Then the session is served there without a new sign-in

  @integration
  Scenario: A refreshed token reaches its session on a replica that never held it
    Given a client that opened a session and then refreshed its OAuth token
    When it presents the new token for that session on another replica
    Then the session is served

  @integration
  Scenario: Only the client ends a session
    Given a client ended its session with DELETE
    When the session id is presented on a replica that holds no copy of it
    Then the response status is 404

  @integration
  Scenario: A lost session asks for a new session, not a new sign-in
    Given a valid credential names a session nobody holds
    When the client sends a request for it
    Then the response status is 404 without a WWW-Authenticate challenge
    And an initialize sent under that id opens a new session

  # --- API keys made in Settings: resolved as the REST API resolves them (issue 11024) ---

  @integration
  Scenario: An API key bound to one project opens a hosted MCP session for that project
    Given an API key made in Settings, bound to one shared project
    When an MCP client sends it as the bearer to /mcp
    Then a session opens for that project and the key is marked used

  @integration
  Scenario: A personal project's API key opens a hosted MCP session
    Given its owner's API key for a personal project, whose own project key the server refuses
    When an MCP client sends the API key as the bearer
    Then a session opens for the personal project

  @integration
  Scenario: An API key reaching several projects is told how to name one
    Given an API key that reaches two projects
    When an MCP client sends it naming no project
    Then the answer is 400 project_required, says to send X-Project-Id and lists the two projects
    And the same key sending one of them in X-Project-Id opens a session for that project
    And the list leaves out other people's personal projects the key may not look inside

  @integration
  Scenario: A revoked or unknown API key is refused by the hosted MCP
    Given a revoked API key, an unknown key, or a key naming a project it does not reach
    When an MCP client sends it as the bearer
    Then the answer is 401 and no session opens
    And a key that only works behind an access gate this server does not run is refused the same way

  @integration
  Scenario: An API key session keeps the project it opened with
    Given an MCP session opened with an API key for one project
    When a later request of that session names another project in X-Project-Id
    Then the answer is 400 mcp_session_project_mismatch, saying to open a new session for it
    And a browser client may send X-Project-Id, as the CORS answer allows it

  @unit
  Scenario: An API key session is offered every tool and each runs as the key in its project
    Given an MCP session opened with an API key for one project
    When it lists its tools and one runs
    Then it is offered the tools a local server run with an API key offers
    And the tool calls the API with that key and that project, so the API asks the key's permission

  @unit
  Scenario: Every tool of an API key session relays the API's refusal of a permission the key lacks
    Given an MCP session opened with a read-only API key
    When it calls each of its tools and the API refuses the key a permission
    Then each tool answers with the API's refusal, and none answers as if it had run

  @unit
  Scenario: Each in-process tool is held to the API key's own permissions
    Given an MCP session opened with an API key
    When a governance tool that runs in the server, not through the API, is called
    Then it first asks whether the key holds the permission the matching API route asks
    And a key without it is refused by name with a way that works, and a revoked key holds nothing
    And a key the matching API route would refuse is refused or not offered the tool, as there

  @integration
  Scenario: The credential census counts an API key as an API key
    When an MCP request is authenticated with an API key made in Settings
    Then the census line names it api_key, not legacy_project_key

  @integration
  Scenario: A bad credential still asks the client to sign in
    When a request presents a credential that is not valid
    Then the response status is 401 with a WWW-Authenticate challenge

  @integration
  Scenario: A store being down asks the client to retry, not to sign in
    Given the store a credential check needs is unreachable
    When a client presents its credential
    Then the response status is 503 with a Retry-After header

  @integration
  Scenario: An open stream is kept alive through idle-timing proxies
    Given a client holds the server's event stream open
    When nothing else is sent for 20 seconds
    Then the stream carries a keepalive comment
    And the session keeps counting against its key's session limit

  # --- The docs endpoint: anyone may read the LangWatch and Scenario docs at /mcp/docs, signed in or not ---

  @integration
  Scenario: An anonymous client at the docs endpoint lists exactly the docs tools
    Given a client with no credential
    When it lists the tools at "/mcp/docs"
    Then it sees "fetch_langwatch_docs" and "fetch_scenario_docs" and no other tool

  @integration
  Scenario: A docs tool at the docs endpoint returns a docs page
    Given a client with no credential
    When it calls "fetch_langwatch_docs" at "/mcp/docs" for a page under the docs
    Then the page is fetched from "https://langwatch.ai/docs/" and its text is returned

  @integration
  Scenario: The docs endpoint refuses a URL outside the docs
    Given a client with no credential
    When it calls "fetch_langwatch_docs" at "/mcp/docs" with a URL on another host
    Then the tool answers an error naming the trusted docs address
    And nothing is fetched

  @integration
  Scenario: The docs endpoint serves no project tool
    Given a client with no credential
    When it calls a project tool at "/mcp/docs"
    Then the call is refused as a tool the server does not have

  @integration
  Scenario: A credential sent to the docs endpoint is neither checked nor used
    Given a client presenting a bearer that is not valid
    When it lists the tools at "/mcp/docs"
    Then it is served the docs tools rather than asked to sign in

  @integration
  Scenario: The MCP endpoint still asks an anonymous client to sign in
    Given a client with no credential
    When it sends an initialize request to "/mcp"
    Then the endpoint answers 401 with a WWW-Authenticate challenge

  @integration
  Scenario: The docs endpoint keeps no session
    Given a client with no credential
    When it initializes and calls a docs tool at "/mcp/docs"
    Then no session id is returned
    And no session record is written

  @integration
  Scenario: The docs endpoint answers only POST
    When a client sends GET or DELETE to "/mcp/docs"
    Then the endpoint answers 405

  @integration
  Scenario: A browser client's preflight to the docs endpoint is answered
    When a browser sends a CORS preflight to "/mcp/docs"
    Then the endpoint answers 200 with headers allowing any origin

  # --- The docs endpoint cannot be turned into an amplifier ---

  @integration
  Scenario: A batch sent to the docs endpoint is refused
    Given a client with no credential
    When it posts a JSON-RPC batch of docs tool calls to "/mcp/docs"
    Then the endpoint answers 400 with a JSON-RPC invalid request error
    And nothing is fetched

  @integration
  Scenario: An oversized body sent to the docs endpoint is refused
    Given a client with no credential
    When it posts a body larger than 64 KB to "/mcp/docs"
    Then the endpoint answers 413
    And nothing is fetched

  @integration
  Scenario: Docs fetches beyond the endpoint's bound are refused rather than queued
    Given 16 docs fetches from the docs endpoint are still in flight
    When another client calls a docs tool for a page not yet fetched
    Then the call answers a tool error asking it to retry
    And no further fetch is started

  @integration
  Scenario: A repeated docs page is served from the cache
    Given a client fetched a docs page through the docs endpoint
    When another client asks for the same page within a minute
    Then it is given the same text without a second fetch

  @integration
  Scenario: A client that disconnects stops its docs fetch
    Given a client's docs tool call is waiting on a docs page
    When the client disconnects
    Then the fetch for that page is aborted

  @unit
  Scenario: The docs endpoint is declared public and the MCP transport stays behind a credential
    Given the hosted MCP route policy declarations
    When the policy for "POST /mcp/docs" is read
    Then it is a public endpoint taking no credential
    And "POST /mcp" still requires an API key
