Feature: The transport-declares lint rule
  A transport declares; it never implements (ARCHITECTURE.md section 8). The
  framework parses, refuses and serialises, and a handler takes
  `{ input, app, actor, scope, authorization, signal }`, calls exactly one API
  operation, and returns a plain value or throws. The rule reads a module's process source
  four ways: every source for the process-only roots it may not build, the
  `transport/` folder for its handlers, transport and `*.module.ts` files for a
  request re-checked by hand, and route families for the HTTP and tRPC
  machinery underneath the chain. Scenarios about route families live in
  api-transport-through-framework.feature.

  @unit
  Scenario: A handler reaching the raw request is reported at the field it takes
    Given a declared handler that destructures a raw context field and reads raw members through aliases
    When the transport-declares rule runs over it
    Then it reports rawContextField on the field's line and rawContextAccess on each access

  @unit
  Scenario: A handler passes the door's authorization through to its one operation
    Given a declared handler that takes authorization and hands it to one app operation
    When the transport-declares rule runs over it
    Then it reports nothing
    And a handler that branches on authorization is still reported at the branch

  @unit
  Scenario: A handler takes the producer its own route declared
    Given route chains that declare withResponse, withResponse("protocol" or "forwarded"), withRawBody or withMultipart
    When the transport-declares rule runs over handlers taking response, request, raw or files
    Then it reports nothing for the fields each route's own chain hands over

  @unit
  Scenario: A handler taking a producer its own route did not declare is reported at the field
    Given handlers taking response, request, raw or files where their route declared no such producer, or only an earlier route in the same chain did
    When the transport-declares rule runs over them
    Then it reports rawContextField at the line and column of each field the route did not declare

  @unit
  Scenario: A route that leaves a field's permission to a handler that never asks it is reported
    Given a route that declares withPermissionWhenPresent with askedBy "handler" for a field
    When its handler never calls askFieldPermission with that field
    Then it reports fieldPermissionNotAsked naming the field
    And a handler that asks under another name or through its context is not reported

  @unit
  Scenario: A handler that shapes the response itself is refused
    Given fluent route handlers that call json(), construct a Response, set a status, return NO_CONTENT or are not inline
    When the transport-declares rule runs over them
    Then each is reported on the line where it happens

  @unit
  Scenario: A handler calls exactly one operation on app
    Given handlers that call app twice, branch, or call app from a callback
    When the transport-declares rule runs over them
    Then it reports multipleOperationCalls, handlerControlFlow and nestedOperationCall where each happens

  @unit
  Scenario: A handler that constructs a service or repository is refused
    Given handlers that construct an App, a Service or a Repository, inline or named
    When the transport-declares rule runs over them
    Then it reports handlerConstructs naming the class

  @unit
  Scenario: A transport that bypasses the framework's typed boundary is refused
    Given a transport that registers raw Hono routes, reads a credential off the context bag or dispatches by string path
    When the transport-declares rule runs over it
    Then each is reported with the typed alternative

  @unit
  Scenario: A handler that refuses a missing input field is sent to the route's schema
    Given handlers that throw when a field of their own input is missing, undefined or empty
    When the transport-declares rule runs over them
    Then it reports handlerChecksInput on each such check, and handlerControlFlow only on a branch that is not one

  @unit
  Scenario: A transport or middleware binding that re-checks the request's media type or body is refused
    Given a server file whose middleware bindings compare the content-type or read the body, and a transport that compares the content-type
    When the transport-declares rule runs over them
    Then it reports mediaTypeCheck on each comparison and requestBodyRead on each body read, and nothing for a content-type only passed on
