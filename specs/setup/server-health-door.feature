Feature: The process boundary's built-in health door
  As an operator running any LangWatch Node process
  I want a health endpoint every process answers without composing one
  So that liveness and metrics scraping are the same shape everywhere

  # WHY THIS EXISTS
  #
  # Every process used to wire its own listener for `/healthz` and its own
  # Prometheus scrape gate, by hand, differently each time. `Server` now hosts
  # one built-in health door on every instance: `/healthz` answers with no
  # composition at all, and a component contributes further routes — like a
  # Prometheus scrape — onto the SAME listener through the one fluent word,
  # `.with(...)`. Metrics ownership moved to `@langwatch/observability`
  # (`prometheusMetrics({ token })`), so a process wires it the same way it
  # wires anything else this framework hosts.

  Background:
    Given a Server has been created

  Rule: The health door is on by default

    @unit
    Scenario: No health port is configured
      Given no health port was configured
      When the server starts
      Then "/healthz" answers 200 on an ephemeral port
      # Every process gets a health door for free, whether or not it composed
      # anything onto the server.

    @unit
    Scenario: A health port is configured
      Given a health port was configured
      When the server starts
      Then the health door binds that port

  Rule: A component contributes routes to the built-in door through .with()

    @unit
    Scenario: A route is mounted alongside the built-in door
      Given a component contributes a route at "/metrics" via .with()
      When that path is requested
      Then the component's own handler answers, on the same listener as "/healthz"

    @unit
    Scenario: .with() returns the server so calls chain
      When a component is mounted with .with()
      Then the same server instance is returned

  Rule: The Prometheus scrape door is token-gated

    @unit
    Scenario: A caller with the matching bearer token is served
      Given the observability metrics route is configured with a token
      When a caller scrapes "/metrics" with the matching bearer token
      Then the response is 200
      And the body is the exposition readMetrics produced

    @unit
    Scenario: A caller without the token is refused
      Given the observability metrics route is configured with a token
      When a caller scrapes "/metrics" with no or the wrong bearer token
      Then the response is 401

    @unit
    Scenario: No token configured serves an empty exposition by default
      Given the observability metrics route is configured with no readMetrics
      When a caller scrapes "/metrics"
      Then the response is 200 with a valid empty Prometheus exposition
      # For a process that exports its metrics through OTLP instead.

  Rule: Unknown paths are 404 on the health door

    @unit
    Scenario: An unrelated path is requested
      When a caller requests a path no route was contributed for
      Then the response is 404

  Rule: Requests in flight at shutdown finish before anything they call into closes

    # The health door is hosted first so it stops last, and it is also the listener that
    # carries the application's requests. Draining it last let in-flight requests run
    # against stores that had already closed ("Cannot use a pool after calling end on the
    # pool"). The application's requests drain right after the door refuses new work.

    @unit
    Scenario: A request in flight at shutdown finishes before any hosted component stops
      Given an application request is still running when the server closes
      When the request finishes
      Then no hosted component has heard shutdown begin or stopped before it finished
      And the components stop afterwards, in reverse order

    @unit
    Scenario: A product request arriving while the application drains is refused by name
      Given an application request is still running when the server closes
      When a new product request arrives during the drain
      Then the response is 503 saying the process is shutting down
      And it carries "Retry-After: 5", so the client resends to a pod still serving
      And "/healthz" still answers 200

    @unit
    Scenario: A request whose client went away still holds the drain until its handler finishes
      Given an application request is still running when the server closes
      And its client has disconnected, so its response is already closed
      When its handler finishes afterwards
      Then no hosted component has heard shutdown begin or stopped before it finished
      # A closed response is not a finished handler: an OTLP handler still sending spans
      # met closed queue staging and logged an error per span.

    @unit
    Scenario: A handler cut at the drain grace gets a short unwind before the stores close
      Given an application request outlives the drain grace
      When the server cuts its response
      Then the handler sees its response closed
      And the components stop only once the handler settles, or the unwind budget runs out

    @unit
    Scenario: The stores close only once every application handler has settled or been aborted
      Given two requests served through the API's HTTP mux are still running at the drain grace
      And the client of one of them has already gone away
      When the server cuts the responses still open
      Then both handlers have seen their request signal abort
      And no hosted component has heard shutdown begin or stopped before they did

    @unit
    Scenario: An open event stream is closed at shutdown rather than waited on
      Given a client holds an event stream open when the server closes
      When the application drains
      Then the stream is closed straight away
      And the components stop without waiting out the drain grace

  Rule: The health door outlives every drain

    @unit
    Scenario: A component drains while the health door stays reachable
      Given a hosted component is draining
      When "/healthz" is requested during that drain
      Then the response is still 200
      # The door is hosted first, so it stops last: a probe during shutdown
      # still sees the process as alive until every drain has finished.

    @unit
    Scenario: The door closes once every component has stopped
      Given the server has finished closing
      When "/healthz" is requested
      Then the request is refused

    @unit
    Scenario: An embedded server frees its door when a drain outruns its budget
      Given a server that does not own its process, as the dev runtime hosts the worker
      And a hosted component whose drain never finishes
      When the server closes and the drain passes its budget
      Then the health door's port is free for the next generation to bind

    @unit
    Scenario: A server closed before it listened releases what was already live
      Given a server whose boot was refused before it listened
      And a hosted component with no start, live from the moment it was hosted
      When the server closes
      Then that component is stopped, so a retry in the same process can set it up again
      And a component that waits for listen to start is not stopped
