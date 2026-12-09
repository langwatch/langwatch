Feature: The connect host serves only the connect routes
  As the operator of LangWatch Cloud
  I need the API to answer the connect host only for the connect routes, and
  to refuse any path that carries dot segments
  So that the connect host can never reach an app route, whatever sits in
  front of the API.

  Background:
    One API process serves both the app host and the connect host
    (`connect.<domain>`), which self-hosted installs call for license sync,
    activation, upgrade diagnostics and the usage report. The edge maps the
    connect host's `/v1/*` onto `/api/connect/v1/*`. The API enforces the same
    boundary itself, on the raw request target, before any route, raw door or
    socket upgrade runs. The health probes are answered ahead of it.
    `LANGWATCH_CONNECT_PUBLIC_URL` names the connect host; unset, nothing is
    scoped by host.
    Decision record: dev/docs/adr/225-the-connect-host-serves-only-the-connect-routes.md

  Rule: The connect host answers only the connect routes

    @integration
    Scenario: an app route on the connect host is answered 404 with no body
      Given LANGWATCH_CONNECT_PUBLIC_URL names connect.example.test
      When a request for /api/auth/session arrives with Host connect.example.test
      Then it is answered 404 with an empty body
      And no route runs

    @integration
    Scenario: a connect route on the connect host still reaches its route
      Given LANGWATCH_CONNECT_PUBLIC_URL names connect.example.test
      When a request for /api/connect/v1/license/sync arrives with Host connect.example.test
      Then the connect route answers it

    @integration
    Scenario: a socket upgrade on the connect host is answered 404
      Given LANGWATCH_CONNECT_PUBLIC_URL names connect.example.test
      When a socket upgrade for a mounted protocol arrives with Host connect.example.test
      Then it is answered 404 and the protocol never sees it

    @unit
    Scenario Outline: other spellings of an app route on the connect host are answered 404
      Given LANGWATCH_CONNECT_PUBLIC_URL names connect.example.test
      When a request for <target> arrives with Host <host>
      Then it is answered 404

      Examples:
        | target                                         | host                     |
        | /api/auth/get-session                          | connect.example.test     |
        | //api/auth/session                             | connect.example.test     |
        | /API/connect/v1/license/sync                   | connect.example.test     |
        | /api/connect/v1                                | connect.example.test     |
        | /v1/traces                                     | connect.example.test     |
        | /api/auth/session                              | CONNECT.example.test:443 |
        | /api/auth/session                              | connect.example.test.    |
        | http://app.example.test/api/auth/session       | connect.example.test     |
        | http://connect.example.test/api/auth/me        | app.example.test         |
        | http://%63onnect.example.test/api/auth/session | app.example.test         |
        | http:///api/connect/v1/license/sync            | connect.example.test     |
        | http:///connect.example.test/api/auth/session  | app.example.test         |

  Rule: Every other host is unaffected

    @integration
    Scenario: the app host still serves its routes
      Given LANGWATCH_CONNECT_PUBLIC_URL names connect.example.test
      When a request for /api/auth/session arrives with Host app.example.test
      Then the route answers it

    @integration
    Scenario: with no connect host configured nothing is scoped by host
      Given LANGWATCH_CONNECT_PUBLIC_URL is not set
      When a request for /api/auth/session arrives with Host connect.example.test
      Then the route answers it

    @unit
    Scenario: LANGWATCH_CONNECT_PUBLIC_URL is unset by default and read as a host name
      Given the environment does not set LANGWATCH_CONNECT_PUBLIC_URL
      Then the API scopes no host
      And when it is set to https://connect.example.test it scopes connect.example.test

  Rule: A path with dot segments is refused on every host

    @integration
    Scenario: a dot-segment path is refused 400 before any route, on the app host too
      When a request for /api/connect/v1/../../auth/session arrives with Host app.example.test
      Then it is answered 400 with an empty body
      And no route runs

    @unit
    Scenario Outline: every spelling of a dot segment is refused
      When a request for <target> arrives on any host
      Then it is answered 400

      Examples:
        | target                                    |
        | /v1/../api/auth/session                   |
        | /v1/./api/auth/session                    |
        | /v1/%2e%2e/api/auth/session               |
        | /v1/%2E./api/auth/session                 |
        | /v1/.%2e/api/auth/session                 |
        | /v1/..%2fapi/auth/session                 |
        | /v1/..%2Fapi/auth/session                 |
        | /v1/..%5capi/auth/session                 |
        | /v1/..\api/auth/session                   |
        | /v1/%252e%252e/api/auth/session           |
        | /v1/%25252525252e/api/auth/session        |
        | /v1/%25%32%65%25%32%65/api/auth/session   |
        | /api/connect/v1/license/..                |
        | http://app.example.test/v1/../api/auth/me |

    @unit
    Scenario: dots inside a segment are not dot segments
      When a request for /api/prompts/v1..2/a.b?next=/../x arrives on any host
      Then it is not refused
