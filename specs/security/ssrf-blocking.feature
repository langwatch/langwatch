Feature: SSRF blocking via BLOCK_LOCAL_HTTP_CALLS toggle (TS + Go parity)
  As a self-hosted operator or LangWatch SaaS administrator
  I want a single, explicit env var to control whether outbound HTTP calls
  to private/local networks are blocked across both the TypeScript app and
  the Go NLP engine
  So that I can either reach internal services on-prem (toggle off) or
  enforce SSRF protection on multi-tenant SaaS (toggle on) without relying
  on indirect signals like NODE_ENV or IS_SAAS.

  The toggle is only worth having if every egress path reads it. The Go engine
  refused private addresses unconditionally for a while, ignoring the variable
  its own config declared, which is how a self-hosted install could permit an
  internal endpoint everywhere except the one path that actually runs agents.

  Implementations:
    - TS: packages/ssrf/src/index.ts (scenario runner, webhooks)
    - Go: services/nlpgo/app/engine/blocks/httpblock/ssrf.go (workflow HTTP
      nodes, which is what an HTTP agent runs as, and remote attachments)
    - Go: services/aigateway/adapters/egress (model provider calls from the
      gateway and from the NLP service's in-process dispatcher)
    - Both Go paths connect through pkg/ssrf/dial.go (PinnedDialer)
    - Python: services/langevals/langevals_core/langevals_core/egress_policy.py
      and egress.py (evaluator model calls, through litellm's httpx clients)

  # ============================================================================
  # Default behavior — toggle unset/false
  # ============================================================================

  Rule: When BLOCK_LOCAL_HTTP_CALLS is unset or false, local network calls succeed
    The default is permissive so on-prem operators can reach internal services
    out of the box. SaaS deployments must opt in by setting the var to true.

    @unit
    Scenario Outline: <impl> allows private IP literals when BLOCK_LOCAL_HTTP_CALLS is unset
      Given BLOCK_LOCAL_HTTP_CALLS is unset
      When <impl> validates a URL with hostname <hostname>
      Then the validation passes
      And no SSRF block error is raised

      Examples:
        | impl   | hostname    |
        | TS     | 10.0.5.3    |
        | TS     | 192.168.1.1 |
        | TS     | 127.0.0.1   |
        | TS     | localhost   |
        | Go     | 10.0.5.3    |
        | Go     | 192.168.1.1 |
        | Go     | 127.0.0.1   |
        | Go     | localhost   |

    @unit
    Scenario Outline: <impl> allows private IP literals when BLOCK_LOCAL_HTTP_CALLS is "false"
      Given BLOCK_LOCAL_HTTP_CALLS is "false"
      When <impl> validates a URL with hostname 10.0.0.5
      Then the validation passes

      Examples:
        | impl   |
        | TS     |
        | Go     |

  # ============================================================================
  # Enabled behavior — toggle true
  # ============================================================================

  Rule: When BLOCK_LOCAL_HTTP_CALLS is true, local network calls are blocked
    Both implementations block private IPv4, IPv6, loopback, link-local, and
    hostnames that DNS-resolve to those ranges.

    @unit
    Scenario Outline: <impl> blocks private IP literals when BLOCK_LOCAL_HTTP_CALLS is "true"
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      And ALLOWED_PROXY_HOSTS is empty
      When <impl> validates a URL with hostname <hostname>
      Then the validation fails with an SSRF block error

      Examples:
        | impl   | hostname    |
        | TS     | 127.0.0.1   |
        | TS     | 10.0.5.3    |
        | TS     | 192.168.1.1 |
        | TS     | 0.0.0.0     |
        | TS     | localhost   |
        | TS     | ::1         |
        | Go     | 127.0.0.1   |
        | Go     | 10.0.5.3    |
        | Go     | 192.168.1.1 |
        | Go     | 0.0.0.0     |
        | Go     | localhost   |
        | Go     | ::1         |

    @unit
    Scenario Outline: <impl> blocks DNS rebinding to private IPs when BLOCK_LOCAL_HTTP_CALLS is "true"
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      And the hostname "internal.example.com" resolves to 10.0.5.3
      When <impl> validates "http://internal.example.com/"
      Then the validation fails with an SSRF block error

      Examples:
        | impl   |
        | TS     |
        | Go     |

  # ============================================================================
  # Allowlist — same semantics on both sides
  # ============================================================================

  Rule: ALLOWED_PROXY_HOSTS is a literal hostname allowlist evaluated regardless of NODE_ENV
    Match is case-insensitive on hostname only (port is ignored). Matches bypass
    private-IP/localhost checks, and the .internal/.local/.localhost block for
    on-premise hosts. Cloud metadata and a cloud provider's own domains are
    NEVER bypassed.

    @unit
    Scenario Outline: <impl> allows allowlisted host even when BLOCK_LOCAL_HTTP_CALLS is "true"
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      And ALLOWED_PROXY_HOSTS is "10.0.5.3,internal.example.com"
      When <impl> validates a URL with hostname 10.0.5.3
      Then the validation passes

      Examples:
        | impl   |
        | TS     |
        | Go     |

    @unit
    Scenario Outline: <impl> allowlist works in production NODE_ENV
      Given NODE_ENV is "production"
      And BLOCK_LOCAL_HTTP_CALLS is "true"
      And ALLOWED_PROXY_HOSTS is "10.0.5.3"
      When <impl> validates "http://10.0.5.3/api"
      Then the validation passes

      Examples:
        | impl   |
        | TS     |
        | Go     |

    @unit
    Scenario Outline: <impl> hostname not in allowlist is still blocked
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      And ALLOWED_PROXY_HOSTS is "10.0.5.3"
      When <impl> validates "http://10.0.5.4/"
      Then the validation fails with an SSRF block error

      Examples:
        | impl   |
        | TS     |
        | Go     |

  # ============================================================================
  # On-premise hosts — blocked by default, allowlistable per host
  # ============================================================================

  Rule: An operator can reach a specific on-premise .internal or .local host through ALLOWED_PROXY_HOSTS
    LangWatch running inside a customer datacentre has to call services named
    under .internal, .local or .localhost. Those suffixes are refused whatever
    BLOCK_LOCAL_HTTP_CALLS says, but unlike cloud internal domains they name
    private infrastructure that hands out no ambient credentials, so an
    operator may name one exact host in the allowlist. Naming a cloud
    provider's own domain (.amazonaws.com, .compute.internal, .ec2.internal, .google.internal)
    still fails. packages/egress and the Go scenario runner behave the
    same.

    @unit
    Scenario: An allowlisted on-premise .local host is reachable
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      And ALLOWED_PROXY_HOSTS is "llm.corp.local"
      When the validator checks "http://llm.corp.local/v1/chat"
      Then the validation passes

    @unit
    Scenario: A .local host the allowlist does not name stays refused
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      And ALLOWED_PROXY_HOSTS is "llm.corp.local"
      When the validator checks "http://other.corp.local/api"
      Then the validation fails with an SSRF block error

    @unit
    Scenario: An allowlisted on-premise .internal host is reachable
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      And ALLOWED_PROXY_HOSTS is "llm.corp.internal"
      When the validator checks "https://llm.corp.internal/v1"
      Then the validation passes
      But it fails when that host resolves to a cloud metadata address

    @unit
    Scenario: A .internal host the allowlist does not name stays refused
      Given ALLOWED_PROXY_HOSTS is "llm.corp.internal"
      When the validator checks "https://other.corp.internal/v1"
      Then the validation fails with an SSRF block error, whatever BLOCK_LOCAL_HTTP_CALLS says

    @unit
    Scenario: A cloud internal domain cannot be allowlisted
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      And ALLOWED_PROXY_HOSTS is "s3.amazonaws.com"
      When the validator checks "http://s3.amazonaws.com/bucket"
      Then the validation fails with an SSRF block error

    @unit
    Scenario: A host name longer than DNS allows cannot be allowlisted
      Given ALLOWED_PROXY_HOSTS names a .local host of 254 characters
      When the validator checks a URL on that host
      Then the validation fails with an SSRF block error without judging its labels one by one

    @unit
    Scenario: A cloud internal domain with an on-premise suffix added cannot be allowlisted
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      And ALLOWED_PROXY_HOSTS is "metadata.google.internal.local"
      When the validator checks "http://metadata.google.internal.local/computeMetadata/v1/"
      Then the validation fails with an SSRF block error

  # ============================================================================
  # Cloud metadata — ALWAYS blocked, no escape
  # ============================================================================

  Rule: Cloud metadata endpoints are always blocked, regardless of toggle or allowlist
    These endpoints expose IAM credentials and are never legitimately needed by
    user workflows. Both implementations refuse them unconditionally.

    @unit
    Scenario Outline: <impl> blocks cloud metadata even when BLOCK_LOCAL_HTTP_CALLS is "false"
      Given BLOCK_LOCAL_HTTP_CALLS is "false"
      When <impl> validates a URL with hostname <metadata_host>
      Then the validation fails with a metadata security error

      Examples:
        | impl   | metadata_host           |
        | TS     | 169.254.169.254         |
        | TS     | metadata.google.internal |
        | Go     | 169.254.169.254         |
        | Go     | metadata.google.internal |

    @unit
    Scenario Outline: <impl> blocks cloud metadata even when host is in ALLOWED_PROXY_HOSTS
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      And ALLOWED_PROXY_HOSTS contains "169.254.169.254"
      When <impl> validates "http://169.254.169.254/latest/meta-data/"
      Then the validation fails with a metadata security error

      Examples:
        | impl   |
        | TS     |
        | Go     |

  Rule: The metadata refusal reads the address, not the spelling of the host
    A hostname match is not a metadata check: a name an attacker controls can
    answer with the metadata address, and a bracketed IPv6 literal is a spelling
    no name list contains. The refusal is decided on the address the connection
    would actually be made to, and it is never conditioned on
    BLOCK_LOCAL_HTTP_CALLS.

    @unit
    Scenario: A hostname that resolves to the metadata address is refused with local calls allowed
      Given BLOCK_LOCAL_HTTP_CALLS is "false"
      And the hostname "imds.attacker.example" resolves to the cloud metadata address
      When the TS validator processes "http://imds.attacker.example/latest/meta-data/"
      Then the validation fails with a metadata security error

    @unit
    Scenario: An allowlisted hostname that resolves to the metadata address is refused
      Given ALLOWED_PROXY_HOSTS is "imds-bait.example"
      And the hostname "imds-bait.example" resolves to the cloud metadata address
      When the NLP service's HTTP block connects to "http://imds-bait.example/latest/meta-data/"
      Then the connection is refused with an SSRF block error

    @unit
    Scenario: A bracketed IPv6 metadata literal is refused with local calls allowed
      Given BLOCK_LOCAL_HTTP_CALLS is "false"
      When the TS validator processes a URL whose host is a bracketed IPv6 spelling
        of a metadata address
      Then the validation fails with a metadata security error

    @unit
    Scenario: A bracketed IPv6 private literal is judged as the address it is
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      When the TS validator processes a URL whose host is a bracketed IPv6
        loopback, unique-local or link-local literal
      Then the validation fails with an SSRF block error naming a private address
      And no DNS lookup was attempted for it

    @unit
    Scenario: An admitted bracketed IPv6 host keeps its brackets for the request
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      When the TS validator processes a URL whose host is a bracketed public IPv6
        literal
      Then the validation passes
      And the destination is pinned to that address with the brackets kept for the
        request line and Host header

  # ============================================================================
  # Connecting — only to checked addresses
  # ============================================================================

  Rule: The HTTP block connects only to addresses it checked, falling back across them
    A name can resolve to several addresses. Every one is checked before any
    connection, and the connection goes to a checked address, never to one a
    second lookup returns. Allowlisted or not, the same fallback applies.

    @unit
    Scenario: The HTTP block falls back across the addresses it checked
      Given a hostname that resolves to several addresses, all of which pass the policy
      And the first address does not answer
      When the NLP service's HTTP block connects to that hostname
      Then it connects to the next checked address, never to one it did not check
      And each address of one family gets an equal share of the time left, so one silent address cannot spend it all
      And the other address family starts after a short delay while the first is still trying
      And one deadline covers the lookup and every connection attempt

  Rule: Link-local addresses are never a destination
    Link-local is where platform services answer (cloud metadata, the AWS
    Lambda runtime API). The AI gateway already refuses it whatever the
    policy; the NLP service's HTTP block does too, allowlist included.

    @unit
    Scenario: A workflow HTTP call never reaches a link-local address
      Given BLOCK_LOCAL_HTTP_CALLS is "false", or ALLOWED_PROXY_HOSTS names the host
      When a workflow HTTP call targets a link-local literal or a name resolving to one
      Then the check and the connection both refuse it with an SSRF block error
      And a redirect the client would follow to one is refused before it is sent, through an outbound proxy too
      But through an outbound proxy the proxy resolves the name itself, as the app's fenced fetch does, so its own policy governs what a name reaches

  Rule: Loopback is never reached by rebinding a name
    The early check and the connection each resolve the name, so a name can
    answer a public address to the check and 127.0.0.1 to the connection.
    Every connection resolves once, judges each address and connects only to
    one it judged. Local calls allowed still admit private addresses, but
    loopback only through a loopback literal, localhost or a .localhost name,
    or a host ALLOWED_PROXY_HOSTS names: a public name pointing at 127.0.0.1
    reaches the service's own listeners, which no operator means to permit.

    @unit
    Scenario: Loopback is reached only through a loopback name or the allowlist
      Given BLOCK_LOCAL_HTTP_CALLS is "false"
      When a connection to "rebind.example" resolves to 127.0.0.1
      Then it is refused
      But a connection to 127.0.0.1, localhost, a .localhost name or an allowlisted host is made
      And a connection to 0.0.0.0 or ::, as a literal or through any name, allowlisted or not, is refused, as in the AI gateway

    @unit
    Scenario: A provider endpoint that resolves to loopback only at connect time is not reached
      Given a provider base URL whose name resolves to a public address for the endpoint check
      And to 127.0.0.1 when the gateway connects
      When a model call is dispatched through it
      Then the call fails and the loopback listener never sees a request

    @unit
    Scenario: An allowlisted provider host on loopback is still reached
      Given BLOCK_LOCAL_HTTP_CALLS is "true" and ALLOWED_PROXY_HOSTS names "localhost"
      When a model call is dispatched to a provider on localhost
      Then the provider receives it

    @unit
    Scenario: A provider endpoint that names loopback or metadata directly is refused
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      When a model call is dispatched to a provider at 127.0.0.1 or 169.254.169.254
      Then the call is refused and nothing on loopback sees it

    @unit
    Scenario: A refused provider host is named to the administrator only
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      When a model call is dispatched to a provider at a private address
      Then the caller reads that the server does not allow the address and to ask the administrator
      And the caller reads neither the host nor ALLOWED_PROXY_HOSTS
      And the server's log names the host and ALLOWED_PROXY_HOSTS

    @unit
    Scenario: A workflow HTTP call whose name resolves to loopback only at connect time is not reached
      Given BLOCK_LOCAL_HTTP_CALLS is "false"
      And a workflow HTTP call whose host resolves to a public address for the check and 127.0.0.1 for the connection
      When the NLP service's HTTP block runs it
      Then it fails with an SSRF block error and the loopback listener never sees it

  Rule: Provider calls follow the operator's outbound proxy
    HTTPS_PROXY, HTTP_PROXY and NO_PROXY choose the way out, never what may be
    reached (dev/docs/adr/195-outbound-proxy-in-the-egress-fence.md). A name
    only the proxy can resolve is the proxy's to judge.

    @unit
    Scenario: A provider call goes through the operator's outbound proxy
      Given HTTPS_PROXY names a proxy, and the local resolver knows no public name
      When the AI gateway or the NLP service calls a model provider on the internet
      Then the proxy is asked for a tunnel to the provider's host name
      And a call on a person's Codex account goes the same way
      But a host in NO_PROXY, on loopback or on an allowed private address is called directly

    @unit
    Scenario: An outbound proxy opens no refused address
      Given HTTPS_PROXY names a proxy
      When a model call names cloud metadata, or a private address while local calls are blocked
      Then it is refused and the proxy is never asked
      And so is an address written as one number, in hex, in octal or in a short form, whichever address it is

    @unit
    Scenario: A failed lookup sends the call to the proxy and is logged
      Given HTTPS_PROXY names a proxy, and the local resolver times out or fails
      When a model call names a host
      Then the call goes to the proxy, as for a name the resolver does not know
      And a warning names the host and the lookup's error

    @unit
    Scenario: A Bedrock VPC endpoint is called directly behind an outbound proxy
      Given HTTPS_PROXY names a proxy
      When a Bedrock credential names a VPC endpoint that resolves to a private address
      Then the call goes to that address directly, without a NO_PROXY entry

  Rule: Evaluator model calls follow the same egress policy
    The evaluations service reads BLOCK_LOCAL_HTTP_CALLS and ALLOWED_PROXY_HOSTS
    from its own environment, never from a request's env, and judges every
    connection litellm's httpx clients make. The Helm chart turns blocking on.

    @unit
    Scenario: An evaluator call to a private or loopback endpoint is refused when local calls are blocked
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      When an evaluator's model call names a private, shared or loopback address, or a name resolving to one
      Then it is refused with "private_address" before anything is sent
      And a request's own env cannot lift the block

    @unit
    Scenario: An allow-listed or server-chosen evaluator endpoint reaches its private address
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      And ALLOWED_PROXY_HOSTS names the host, or the server's own environment names the endpoint
      When an evaluator's model call is sent there
      Then it reaches the endpoint
      But a request that names the server's private endpoint itself is still refused

    @unit
    Scenario: An evaluator call never reaches cloud metadata
      Given any BLOCK_LOCAL_HTTP_CALLS value, with or without the host in ALLOWED_PROXY_HOSTS
      When an evaluator's model call targets a metadata address or a name resolving to one
      Then it is refused with "metadata_endpoint"

    @unit @regression
    Scenario: An evaluator call with local calls allowed still refuses what the gateway refuses
      Given BLOCK_LOCAL_HTTP_CALLS is unset
      When an evaluator's model call targets a link-local or unspecified address, as a literal or through any name, allow-listed or not
      Then it is refused with "private_address"
      And a public name resolving to 127.0.0.1 is refused
      But 127.0.0.1, localhost or an allow-listed host on loopback is reached, and other private addresses are let through

    @unit
    Scenario: An evaluator call's redirects and connections are each judged
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      When a permitted endpoint redirects onto the local network, a name rebinds after the check, or a pooled connection is reused for a call whose fence does not admit its peer
      Then nothing is written to the refused destination, on the sync and async paths, streams included

    @unit
    Scenario: An evaluator endpoint name that does not resolve is refused only where the fence must judge it
      Given an endpoint name the local resolver cannot answer
      When local calls are blocked and the call is direct
      Then it is refused with "unresolvable_host"
      But with local calls allowed the connection resolves it, and through an outbound proxy the proxy does

    @unit
    Scenario: An awaited evaluator call looks its endpoint up off the event loop
      When an awaited evaluator model call is judged
      Then its endpoint's lookup runs in a worker thread, so it never stalls other calls

  # ============================================================================
  # Migration — IS_SAAS no longer drives SSRF blocking
  # ============================================================================

  Rule: IS_SAAS does not influence SSRF blocking
    IS_SAAS continues to control license enforcement, billing, and TLS
    self-signed-cert behavior, but it no longer gates private-IP blocking.
    Operators must set BLOCK_LOCAL_HTTP_CALLS explicitly.

    @unit
    Scenario: TS validator ignores IS_SAAS for SSRF blocking
      Given IS_SAAS is "true"
      And BLOCK_LOCAL_HTTP_CALLS is unset
      When the TS validator processes "http://10.0.5.3/"
      Then the validation passes
      And no SSRF block error is raised

    @unit
    Scenario: TS validator with explicit BLOCK_LOCAL_HTTP_CALLS overrides any IS_SAAS state
      Given IS_SAAS is "false"
      And BLOCK_LOCAL_HTTP_CALLS is "true"
      When the TS validator processes "http://10.0.5.3/"
      Then the validation fails with an SSRF block error

  Rule: A hosted deployment refuses to start without the fence
    IS_SAAS still does not turn blocking on by itself: a hosted process that
    finds BLOCK_LOCAL_HTTP_CALLS unset or false refuses to start, so a missing
    or misspelled variable cannot quietly open the private network. Hosted
    means IS_SAAS on a production process for the app, and a deployed
    ENVIRONMENT for the Go services, as the AI gateway has always read it. A
    self-hosted install keeps today's permissive default.

    @unit
    Scenario: The control plane refuses to start on a hosted deployment without BLOCK_LOCAL_HTTP_CALLS
      Given IS_SAAS is "true" and NODE_ENV is "production"
      And BLOCK_LOCAL_HTTP_CALLS is unset or "false"
      When the gateway control plane boots
      Then boot refuses, naming BLOCK_LOCAL_HTTP_CALLS
      But a development process in the hosted mode still starts, so a local stack reaches its stand-ins

    @unit
    Scenario: The control plane refuses to start on a hosted deployment that allowlists an .internal host
      Given IS_SAAS is "true" and NODE_ENV is "production"
      And ALLOWED_PROXY_HOSTS names a host ending in .internal
      When the gateway control plane boots
      Then boot refuses, naming ALLOWED_PROXY_HOSTS
      But a self-hosted deployment with the same list starts

    @unit
    Scenario: The control plane starts on a self-hosted deployment with BLOCK_LOCAL_HTTP_CALLS unset
      Given IS_SAAS is unset
      And BLOCK_LOCAL_HTTP_CALLS is unset
      When the gateway control plane boots
      Then it starts

    @unit
    Scenario: The NLP service refuses to start on a deployed environment without BLOCK_LOCAL_HTTP_CALLS
      Given ENVIRONMENT names a deployed environment such as "production"
      And BLOCK_LOCAL_HTTP_CALLS is unset or "false"
      When the NLP service loads its configuration
      Then it refuses, naming BLOCK_LOCAL_HTTP_CALLS
      But with ENVIRONMENT unset, "local", "development" or "test" it starts with local calls allowed

    @unit
    Scenario: A per-project studio function refuses local destinations as the shared engine does
      Given the app creates and reconciles a studio function per project
      When the process refuses local destinations, or runs as the hosted product
      Then each function carries BLOCK_LOCAL_HTTP_CALLS "true" and the process's ALLOWED_PROXY_HOSTS
      And a function created before is brought up to it on its next reconciliation
      But a self-hosted process that allows local destinations leaves the function's environment as before

    @unit
    Scenario: A per-project studio function refuses to start without the fence
      Given the hosted product creates and reconciles a studio function per project
      Then each function carries the deployment's ENVIRONMENT beside BLOCK_LOCAL_HTTP_CALLS "true"
      So the NLP service's own boot check refuses a function that ever loses the fence
      But a self-hosted function gets no ENVIRONMENT, so one that allows local destinations still starts

  Rule: Every refusal reads the same to the caller
    Whether a name does not resolve, resolves to a private address or is an
    internal domain is not something the person who typed the URL learns from
    the answer: they get one refusal, with one message and one status. The
    reason stays in the structured log, where monitoring reads it. A name
    refused from the published deny lists is decided before any lookup; a
    name that does not resolve and one that resolves privately both cost one
    lookup and no connection. Their latency still follows the resolver, so the
    policy does not promise the two answer in the same time.

    @unit
    Scenario: A resolver that fails to answer is not a refusal
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      When the resolver times out or fails for a name instead of saying it does not exist
      Then the call fails with a retryable resolution error, not the address-policy refusal
      And a webhook delivery that meets it is retried

    @unit
    Scenario: The address policy refuses an unresolvable name, a private address and an internal domain alike
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      When the TS address policy refuses a name that does not resolve, a name resolving to a private address, a private literal, a cloud internal domain, a .local name or a metadata endpoint
      Then every refusal carries the same message
      And the reason is on the refusal and in the log, never in its message

    @unit
    Scenario: A provider base URL refusal does not say why
      Given the outbound policy refuses a model provider's base URL
      When the save or the key check is answered
      Then the error carries no refusal reason
      And the customer copy is the same whatever the reason

    @unit
    Scenario: An A2A target URL refusal does not say why
      Given the outbound policy refuses an A2A target's URL
      When the save is answered
      Then the error names the field but carries no refusal reason
      And the customer copy is the same whatever the reason

    @unit
    Scenario: A webhook delivery refusal does not say why
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      When a webhook delivery is refused because its name does not resolve, resolves privately or is an internal domain
      Then the delivery fails terminally with the same customer copy for each

    @unit
    Scenario: A workflow HTTP call to a name that does not resolve is refused like a private address
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      When the NLP service's HTTP block calls a name that does not resolve
      Then it fails with the SSRF block error, as a private address does, not with the resolver's message
      But with local calls allowed the resolver's own error still reaches the author

    @unit
    Scenario: A remote attachment refusal reads the same whatever the reason
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      When the NLP service fetches an attachment from a private address or from a name that does not resolve
      Then both are refused with the same message

    @unit
    Scenario: A gateway provider or A2A endpoint refusal reads the same whatever the reason
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      When the AI gateway judges a customer endpoint that resolves to metadata, to a private address, or does not resolve
      Then every refusal is the same blocked error with the same message

    @unit
    Scenario: A scenario HTTP target refusal reads the same whatever the reason
      Given BLOCK_LOCAL_HTTP_CALLS is "true"
      When the scenario runner refuses a metadata endpoint, an internal domain, a private address or a name that does not resolve
      Then every refusal carries the same message the TS address policy gives
