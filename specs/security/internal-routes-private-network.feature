Feature: Internal routes answer only callers inside the deployment's network
  As the operator of a LangWatch deployment
  I need `/api/internal/*` to refuse any call that came from outside the
  deployment's private network, even when it carries a valid internal secret
  So that a leaked gateway or Langy secret cannot be used from the internet.

  Background:
    `/api/internal/*` is the private control plane: the AI gateway's signed
    calls (provider config, key resolution, Codex refresh, spend, Connect) and
    the Langy agent's callbacks. Our own callers reach the app inside the
    cluster, straight from a pod, with no proxy in between. A call that passed
    Cloudflare, a load balancer or any other proxy carries a header that proxy
    wrote. The app checks this before any route or secret is read. The Helm
    chart's ingress block and any edge rule stay as further layers.
    Decision record: dev/docs/adr/224-internal-routes-answer-only-the-private-network.md

  Rule: A call from inside the network is answered

    @unit
    Scenario: a call from a private socket peer with no proxy headers reaches its route
      Given a request to /api/internal/gateway/changes
      And its socket peer is 10.0.4.17
      And it carries no proxy headers
      When the internal network gate checks it
      Then the gate lets it through to the route

    @unit
    Scenario: an IPv4-mapped IPv6 peer is read as its IPv4 address
      Given a request to /api/internal/langy/relay/frames from socket peer ::ffff:10.0.4.17
      When the internal network gate checks it
      Then the gate lets it through to the route

    @unit
    Scenario: paths outside /api/internal are never checked
      Given a request to /api/internal-status or /api/v1/traces carrying cf-ray from a public peer
      When the internal network gate checks it
      Then the gate lets it through

  Rule: A call from outside the network is refused before any route runs

    @unit
    Scenario Outline: a call that passed a proxy is refused
      Given a request to /api/internal/gateway/config/vk_1 from socket peer 10.0.4.17
      And it carries the header <header>
      When the internal network gate checks it
      Then it is answered 403 with code forbidden and reason internal_route_via_proxy

      Examples:
        | header           |
        | cf-ray           |
        | cf-connecting-ip |
        | true-client-ip   |
        | x-forwarded-for  |
        | forwarded        |
        | x-real-ip        |

    @unit
    Scenario: a call from a public socket peer is refused
      Given a request to /api/internal/gateway/codex/refresh from socket peer 203.0.113.9
      When the internal network gate checks it
      Then it is answered 403 with code forbidden and reason internal_route_public_peer

    @unit
    Scenario: a call whose socket peer is unknown is refused
      Given a request to /api/internal/gateway/spend-commands that arrived with no socket address
      When the internal network gate checks it
      Then it is answered 403 with code forbidden and reason internal_route_unknown_peer

    @unit
    Scenario: an internal path spelled with percent-encoding, repeated slashes or capitals is still checked
      Given a request from a public peer to /api/%69nternal/gateway/changes, /api/internal%2Fgateway/changes, /api//internal/gateway/changes or /API/Internal/gateway/changes
      And the same holds for /api/%69nternal/gateway/config/vk1%FF, where a malformed escape elsewhere stops a whole-path decode but the router still decodes the valid ones
      When the internal network gate checks it
      Then it is answered 403 with code forbidden and reason internal_route_public_peer

    @unit
    Scenario: every refusal leaves a warn line saying where the call came from
      Given a refused request to /api/internal/gateway/codex/refresh
      When the internal network gate refuses it
      Then the langwatch:internal-network logger writes one warn line
      And the line carries the refusal code, the path, the socket peer, the user agent and the cf-ray header

    @integration
    Scenario: the API process refuses a proxied internal call before routing
      Given the API process's HTTP mux with the internal network gate installed
      When a request to /api/internal/gateway/health arrives carrying cf-ray
      Then it is answered 403 with reason internal_route_via_proxy
      And the response still carries the security headers

  Rule: The operator can opt out for a gateway behind a proxy of their own

    @unit
    Scenario: the protection is on by default
      Given INTERNAL_ROUTES_PRIVATE_NETWORK_ONLY is not set
      When the API process reads its config
      Then internal routes answer only private, unproxied peers

    @unit
    Scenario: INTERNAL_ROUTES_EXTRA_NETWORKS admits a pod network outside the private set
      Given INTERNAL_ROUTES_EXTRA_NETWORKS lists 2600:1f18::/32 and 35.192.0.0/14
      When a request to /api/internal/gateway/changes arrives from 2600:1f18:4:5::9 with no proxy headers
      Then the gate lets it through to the route's own secret check
      And a peer outside every range is still refused with reason internal_route_public_peer

    @unit
    Scenario: INTERNAL_ROUTES_NETWORKS limits internal routes to the operator's own ranges
      Given INTERNAL_ROUTES_NETWORKS lists 10.20.0.0/16
      When a request to /api/internal/gateway/config/vk1 arrives from 10.30.5.9 with no proxy headers
      Then it is answered 403 with reason internal_route_public_peer
      And a request from 10.20.7.17 or from loopback reaches the route's own secret check

    @unit
    Scenario: INTERNAL_ROUTES_PRIVATE_NETWORK_ONLY=false admits proxied and public callers
      Given INTERNAL_ROUTES_PRIVATE_NETWORK_ONLY is false
      When a request to /api/internal/gateway/changes arrives from a public peer through a proxy
      Then the gate lets it through to the route's own secret check
