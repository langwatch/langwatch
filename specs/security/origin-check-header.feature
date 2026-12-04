Feature: An optional origin check header
  As an operator whose public address sits behind a CDN
  I want the API process to look for a shared header value that only my CDN adds
  So that a request which reached the process by another route can be counted, or refused.

  The check is off unless ORIGIN_AUTH_MODE is log or enforce, so a self-hosted
  deployment is unaffected. ORIGIN_AUTH_SECRET holds the value, ORIGIN_AUTH_HEADER
  names the header, and ORIGIN_AUTH_EXEMPT_ADDRESSES lists the peers (addresses or
  CIDR ranges, such as a private network) that need no header.

  Rule: Off by default

    @unit
    Scenario: No mode set means no check
      Given ORIGIN_AUTH_MODE is not set
      When a request arrives without the header
      Then it is served and nothing is counted

  Rule: The value is compared in constant time

    @unit
    Scenario: A request carrying the value is valid
      Given the mode is enforce and the secret is set
      When a request from a public peer carries the header with the secret
      Then it is served

    @unit
    Scenario: A request carrying another value is refused
      Given the mode is enforce and the secret is set
      When a request from a public peer carries the header with a different value of the same length or another length
      Then it is refused with 403

    @unit
    Scenario: A request without the header is refused
      Given the mode is enforce and the secret is set
      When a request from a public peer carries no header
      Then it is refused with 403

  Rule: WebSocket upgrades pass the same check

    @integration
    Scenario: A WebSocket upgrade without the header is refused
      Given the mode is enforce and the secret is set
      When a WebSocket upgrade from a public peer carries no header
      Then it is refused with 403 and the connection is closed
      And in log mode the same upgrade is logged and allowed

  Rule: Exempt peers need no header

    @unit
    Scenario: A peer inside an exempt range is served without the header
      Given the mode is enforce and 10.0.0.0/16 is exempt
      When a request from 10.0.3.7 carries no header
      Then it is served

    @unit
    Scenario: A forged forwarding header does not make a public peer exempt
      Given the mode is enforce and 10.0.0.0/16 is exempt
      When a request from a public peer carries X-Forwarded-For 10.0.3.7 and no header
      Then it is refused with 403

  Rule: Log mode counts and serves

    @unit
    Scenario: A request that would be refused is counted and served in log mode
      Given the mode is log and the secret is set
      When a request from a public peer carries no header
      Then it is served
      And one log line and one metric increment record it, without the value or the header

    @integration
    Scenario: Flagged requests are logged at most once a minute per verdict
      Given the mode is log and the secret is set
      When three requests without the header arrive within a minute, and one more a minute later
      Then the counter records four
      And two log lines are written, the second saying two were skipped

  Rule: The app behind the check never sees the secret

    @integration
    Scenario: The app behind the check never sees the secret
      Given the mode is enforce and the secret is set
      When a request is admitted, with the secret, with a wrong value in log mode, or from an exempt peer
      Then the request reaches the app without that header, in its parsed and its raw headers

  Rule: A mode without a secret refuses to boot

    @unit
    Scenario: log or enforce with no secret is a configuration error
      Given ORIGIN_AUTH_MODE is log or enforce and ORIGIN_AUTH_SECRET is not set
      When the process reads its configuration
      Then it refuses to start, naming both settings

    @unit
    Scenario: A short or blank secret refuses to boot
      Given ORIGIN_AUTH_SECRET is shorter than 32 characters, or starts or ends with whitespace
      When the process reads its configuration
      Then it refuses to start, naming ORIGIN_AUTH_SECRET

    @unit
    Scenario: An unusable header name refuses to boot
      Given ORIGIN_AUTH_HEADER holds a space or another character a header name cannot have
      When the process reads its configuration
      Then it refuses to start, naming ORIGIN_AUTH_HEADER

    @unit
    Scenario: An unreadable exempt entry refuses to boot
      Given ORIGIN_AUTH_EXEMPT_ADDRESSES holds a hostname
      When the process reads its configuration
      Then it refuses to start

  Rule: A flagged request says who it claims to be

    @unit
    Scenario: A refused or flagged request is logged with who it says it came from
      Given the mode is log or enforce
      When a request without a valid header carries cf-worker, cf-ray and a user agent
      Then the log line holds the Worker zone name, the ray id, the path without its query and the user agent
      And it holds neither the origin header nor the secret
      And each value is cut to 200 characters with control characters replaced
