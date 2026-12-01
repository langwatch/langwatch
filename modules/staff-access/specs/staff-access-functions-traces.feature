Feature: Trace ops functions
  A staff session reads the platform's own traces from Tempo with TraceQL it writes. "org.traces"
  answers only spans tied to the approved organization, and "platform.traces" answers any span
  under "ops:read". Both answer an allowlist of fields: ids, route patterns, known operation
  names, states, codes and times, never an error message, a raw path or an attribute as stored.
  ADR-202, amendment 2026-12-01.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia holds the platform-operator grant and has a passkey
    And Tempo holds the traces of ACME and Globex

  Rule: A query is read by a strict TraceQL reader before it is sent

    @unit
    Scenario: A TraceQL query is read and sent in one canonical form
      Given a query with quoted strings, backtick strings, comments and nested parentheses
      When it is read
      Then the query sent holds the same selectors and stages without comments

    @unit
    Scenario: A query the reader cannot tokenize is refused with its position
      Given a query with an unterminated string, comment, selector or an unknown character
      When it is read
      Then it is refused with "staff_trace_query_refused" naming the position

    @unit
    Scenario: A query that names a field outside the allowlist is refused by name
      Given a query that names "statusMessage", "event.exception.message" or "span.url.path"
      When it is read
      Then it is refused naming that field, in filters, select, by and metrics alike

    @unit
    Scenario: An unscoped or quoted field goes through the same check
      Given a query that names ".url.path" or span."url.path"
      When it is read
      Then it is refused naming that field

    @unit
    Scenario: A regular expression or an ordering over stored text is refused
      Given a query that matches "name" with a regular expression or orders it against text
      When it is read
      Then it is refused, and only "resource.service.name" takes a regular expression

    @unit
    Scenario: A span name in a query must be a route pattern or a known operation
      Given a query that compares "name" or "span.http.route" with free text
      When it is read
      Then it is refused

    @unit
    Scenario: Hints and stages the reader does not know are refused
      Given a query with "with(...)", "compare(...)" or an unknown stage
      When it is read
      Then it is refused naming the stage

  Rule: Every selector of an organization's query carries the organization's condition

    @unit
    Scenario: Every selector carries the organization's condition
      Given a query with empty selectors, nested groups and structural operators
      When it is rewritten for ACME
      Then each selector reads as its own condition and ACME's condition together

    @unit
    Scenario: No generated query yields a selector without the organization's condition
      Given thousands of generated queries with braces, quotes, comment markers and unicode in strings
      When each is rewritten for ACME
      Then each is refused or every selector it sends carries ACME's condition

    @unit
    Scenario: A project slug that is a prefix of another does not match it
      Given ACME owns project slug "acme" and Globex owns project slug "acme-two"
      When a browser span for path "/acme-two/traces" is checked against ACME
      Then it does not belong to ACME
      And a slug holding expression characters is matched as plain text

    @unit
    Scenario: A span with ids of two organizations belongs to neither
      Given a server span with ACME's organization id and Globex's project id
      When it is checked against ACME
      Then it does not belong to ACME

  Rule: org.traces answers only spans tied to the approved organization

    @integration
    Scenario: org.traces answers the organization's server and browser spans
      Given a redeemed "org:metadata" session on ACME naming "org.traces"
      When the agent calls "org.traces" with "{ duration > 1ms }"
      Then every row is a span of ACME
      And no row holds a path, message, name or id of Globex

    @integration
    Scenario: org.traces with the rewriter switched off still answers no other organization's span
      Given the rewriter sends the query without the organization's condition
      When the agent calls "org.traces"
      Then the spans Tempo answered for Globex are dropped

    @integration
    Scenario: org.traces with the result check switched off still reads no other organization's span
      Given the check on the result keeps every span
      When the agent calls "org.traces"
      Then Tempo was asked only for ACME's spans and answered only those

    @integration
    Scenario: org.traces answers only the organization's spans of a trace it names
      Given one trace holds spans of ACME, spans of Globex and spans tied to no organization
      When the agent calls "org.traces" with that trace id
      Then only ACME's spans are answered

    @integration
    Scenario: org.traces refuses metrics, tag names and other organizations' projects
      Given a redeemed "org:metadata" session on ACME naming "org.traces"
      When the agent sends a metrics query, or names Globex's project
      Then it is refused

    @integration
    Scenario: org.traces narrows to one project of the organization
      Given a redeemed "org:metadata" session on ACME naming "org.traces"
      When the agent calls "org.traces" with one of ACME's project ids
      Then only that project's spans are answered

    @integration
    Scenario: org.traces refuses an organization too large for one query
      Given ACME holds more projects than one query can name
      When the agent calls "org.traces" without a project id
      Then it is refused asking for a project id

  Rule: platform.traces answers any span under ops:read

    @integration
    Scenario: platform.traces answers spans of any organization
      Given a redeemed "ops:read" session naming "platform.traces"
      When the agent calls "platform.traces" with a query
      Then spans of ACME and Globex are answered
      And the query is recorded in the trail

    @integration
    Scenario: platform.traces answers a metrics query as series
      Given a redeemed "ops:read" session naming "platform.traces"
      When the agent calls "platform.traces" for metrics by service
      Then it answers each series' labels, times and values

    @integration
    Scenario: platform.traces answers the allowlisted tag names Tempo holds
      Given a redeemed "ops:read" session naming "platform.traces"
      When the agent calls "platform.traces" for tag names
      Then it answers the allowlisted names and how many others were withheld

    @integration
    Scenario: platform.traces is not reachable from an organization session
      Given Olivia enrolled "laptop agent"
      When the agent asks for "org:metadata" on ACME naming "platform.traces"
      Then it is refused 422 with "staff_function_scope_mismatch"

  Rule: Nothing a caller or customer wrote comes out

    @integration
    Scenario: Emails, prompts, tokens and workflow inputs never come out of a trace
      Given spans whose names, messages, attributes and events hold an email, a prompt, a token and a workflow input
      When the agent reads them by query, by trace id, as metrics and as tag names
      Then none of those texts is in any answer

    @unit
    Scenario: A span name that is not a route pattern or a known operation is withheld
      Given span names that hold caller text
      When each name is answered
      Then free text is withheld and an unknown path segment reads as "*"

    @unit
    Scenario: A stored value that does not have its field's shape is withheld
      Given free text in the error, route, status, navigation and boot fields
      When the span is answered
      Then each of those fields is empty

  Rule: The read is bounded and says what it could not see

    @integration
    Scenario: A window past the retention says so instead of reading as no traces
      Given a redeemed "ops:read" session naming "platform.traces"
      When the agent asks for a window that ended over 72 hours ago
      Then the answer is empty with coverage "expired" and Tempo is not asked
      And a window that starts before the retention answers coverage "partly_expired"
      And a trace id that finds nothing answers coverage "unknown"

    @integration
    Scenario: A window over 24 hours is refused
      Given a redeemed "ops:read" session naming "platform.traces"
      When the agent asks for 25 hours
      Then it is refused 422 with "staff_function_bad_input"

    @integration
    Scenario: A trace read pages over its spans
      Given a trace with more spans than one page
      When the agent reads it and passes the cursor on
      Then every span is answered once

    @integration
    Scenario: A deployment without a trace store says traces are not configured
      Given the deployment names no Tempo endpoint
      When the agent calls "org.traces" or "platform.traces"
      Then it is refused with "staff_traces_not_configured"

    @integration
    Scenario: A trace store that fails is reported without its own words
      Given Tempo answers an error, a redirect, too many bytes, broken JSON or nothing in time
      When the agent calls "platform.traces"
      Then it is refused with "staff_trace_store_unavailable" and a reason code only
      And the redirect's target was never asked
