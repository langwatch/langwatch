# See ../adrs/20260828-trpc-framework-boundary.md
Feature: tRPC framework boundary

  @typecheck @architecture @unit
  Scenario: A root preserves concrete transport types
    Given a root declares a context and a procedure input
    When a router caller invokes that procedure
    Then its context, input and output remain concrete
    And the framework imports no application or feature module

  @typecheck @architecture @unit
  Scenario: A procedure cannot be built without an authorization declaration
    Given a procedure has declared its input
    When no permission, opt-out or in-service authorization is declared
    Then the builder offers no query or mutation to call
    And the procedure does not compile

  @unit
  Scenario: A procedure that runs with no caller is declared, not assumed
    Given a sign-up that predates the account it creates
    When it declares that it answers without a credential, with the written reason that is safe
    Then nothing is asked about who is calling, and its handler is handed no caller and no scope
    And no row is written to the audit trail, because nobody is behind the request
    And a declaration with no written reason, or whose input names a tenant, is refused where it is written
    And a process whose runtime has no anonymous procedure is refused at the mount, naming the procedure

  @unit
  Scenario: A tRPC procedure reads middleware context its mount resolved, never the request
    Given a procedure that needs the address a caller reached us at, and one that needs the browser session it arrived on
    When each declares the middleware context it needs and the process binds one value for each at the mount
    Then each handler is handed the values it declared, parsed, after its own arguments and in the order it declared them
    And where an address comes from is the mount's answer, so the header a deployment trusts is named once, by it
    And a mount that bound no value for a declared middleware context is refused, naming it and the procedure

  @unit
  Scenario: A procedure may require several permissions together
    Given a read that needs standing on two features at once
    When it names both permissions in one declaration
    Then each is asked before the handler runs, at the scope the input names
    And the first one the caller lacks is the whole answer, with one refusal code, and the handler never runs
    And a set naming fewer than two, repeating one, or sharing no scope that grants them all is refused where it is written

  @unit
  Scenario: A procedure asks whether its tenant holds an entitlement
    Given a procedure declares that its tenant must hold the Enterprise entitlement
    When a caller the access check admitted reaches it
    Then the tenant the access check resolved is the one the entitlement is asked about
    And a tenant that holds it reaches the handler
    And a tenant that does not is refused before the handler runs, with the refusal the plan gate gave
    And a procedure that runs with no caller may not ask, because it resolves no tenant
    And a procedure asking when the process reads no entitlements fails the build, naming the port

  @unit
  Scenario: A secret typed into a scalar field never reaches the audit trail
    Given a mutation whose action path carries its secret in a top-level field
    When its arguments are prepared for the audit trail
    Then that field's value is redacted
    And the field name is kept

  @unit
  Scenario: A refused call that names an empty scope id keeps its refusal
    Given a call whose input carries an empty projectId or organizationId
    When the refusal is written to the audit trail
    Then the row names no project or organization
    And the caller receives the refusal, not an internal server error

  @unit
  Scenario: A database with no connection to give is a retryable service-unavailable over tRPC
    Given a procedure whose store could not get a Postgres connection or start a transaction in time
    When the client calls that procedure
    Then the call fails as SERVICE_UNAVAILABLE carrying the handled 503, marked retryable with its wait

  @integration
  Scenario: The process policy logs and spans a busy database as a handled 503
    Given a procedure behind the process policy whose store could not get a Postgres connection in time
    When the client calls that procedure
    Then it is answered as the handled 503 database_busy
    And it is not reported to the exception reporter as an unhandled fault

  @unit
  Scenario: A live subscription whose store has no connection to give ends with the handled 503
    Given a subscription whose store could not get a Postgres connection in time
    When the stream is being served
    Then the error frame carries the handled database_busy, marked retryable
    And the failure is logged with that handled code as a platform fault

  @integration
  Scenario: A value the store cannot hold is a validation failure through both API doors
    Given a procedure whose store refuses a string holding a NUL byte as a data exception
    When the client calls that procedure
    Then it is answered as the handled 422 validation_error, the same as through REST
    And it is not reported to the exception reporter as an unhandled fault

  @unit
  Scenario: A live subscription given a value the store cannot hold ends with a validation failure
    Given a subscription whose store refuses a string holding a NUL byte as a data exception
    When the stream is being served
    Then the error frame carries the handled validation_error
    And the failure is logged as a warning, not an error

  @unit
  Scenario: A live subscription the client closed is not logged as a failure
    Given a subscription whose stream rejects with an abort once its client disconnects
    When the client closes the stream
    Then nothing is logged as an SSE handler error

  @unit
  Scenario: A live subscription refused for access is logged as a warning, not an error
    Given a subscription the access policy refuses because the subscriber is signed out or not allowed
    When the stream is being served
    Then the refusal is logged as a warning
    And nothing is logged as an error

  @unit
  Scenario: A live subscription whose own signal aborted is the stream closing, not a failure
    Given a subscription whose request signal aborted before its stream rejected with an abort
    When the stream is being served
    Then nothing is logged as an SSE handler error
    And a genuine failure on a live signal is still logged as an SSE handler error

  @unit
  Scenario: A slow call is raised without burying the log
    Given a call succeeds slower than its budget
    When it is recorded
    Then it is warned about at most once per interval per path
    And the next warning reports how many calls went unwarned

  @unit @unimplemented
  Scenario: A chain-defined procedure runs the process policy around its parsed input
    Given a procedure is defined through the fluent chain with an input, an output and an access declaration
    When a caller invokes it
    Then the input is parsed before the process policy runs
    And the policy is the one the process declared for that access decision

  @unit @unimplemented
  Scenario: An answer that its declared output schema refuses is raised where it is cheap to find
    Given a procedure declares the shape of its answer
    When the process asks for answers to be checked
    Then an answer the shape refuses is raised, naming the procedure and the field
    And an answer it accepts reaches the caller unchanged

  @unit @typecheck @unimplemented
  Scenario: A chain-built router is the same type the client already sees
    Given a router is built through the fluent chain
    When it is compared with the same router written by hand
    Then the two are the same type, not merely assignable

  @unit @typecheck @unimplemented
  Scenario: A stream declared through the chain is the same procedure the client subscribes to
    Given a subscription is defined through the fluent chain
    When it is compared with the same subscription written by hand
    Then the two are the same type
    And every value the stream yields is checked against its declared shape, not only the first

  @unit @unimplemented
  Scenario: A surface that is one procedure declares it on the same chain
    Given a feature's whole tRPC surface is a single procedure mounted at the root
    When it is declared on the chain
    Then what comes back is the procedure itself, not a router around it
    And it carries the same input, output and access declarations any procedure does

  @unit @unimplemented
  Scenario: A service mounts a child router without writing a record by hand
    Given a feature nests another router inside its own surface
    When the child is mounted on the chain by name
    Then the built router nests it exactly where hand-writing the record put it

  @unit @unimplemented
  Scenario: A surface whose every procedure carries its own policy declares none
    Given every procedure on a surface declares a custom permission
    When the surface is opened with no policy at all
    Then it builds, and a procedure that asks for a declared permission is refused by name


  # JSON only on the wire. The transformer that used to wrap it cost 31.5 ms to
  # encode a 428 KB payload against JSON's 1.1 ms, and the extra types it
  # preserved were not worth that on a read path.
  @unit
  Scenario: No transformer is configured on either side
    Given the process builds its tRPC root
    When the root's runtime configuration is read
    Then no data transformer is registered
    And the browser transport registers none either

  @unit
  Scenario: An instant crosses the wire as an ISO 8601 string
    Given a procedure answers with an instant
    When the response is encoded for the wire
    Then the instant is an ISO 8601 string
    And the client's type for that field says string

  @unit
  Scenario: A stored row's timestamp column arrives as a string
    Given a procedure answers with a stored row carrying a timestamp column
    When the client receives the answer
    Then that column holds an ISO 8601 string
    And a caller that needs an instant parses it at the point of use

  @unit
  Scenario: The live subscription lane carries plain JSON
    Given a subscriber opens a live procedure
    When an entry is written to the stream
    Then the frame is plain JSON
    And the subscription input was encoded as plain JSON too

  # A tab left open on the release before plain JSON still wraps its input in
  # the transformer envelope. It is told it is out of date, never served; it
  # reloads onto this release through its own stale-chunk recovery.
  @unit
  Scenario: A call wrapped in the old transformer envelope is told its page is out of date
    Given a procedure whose input is a plain object
    When an old client calls it with the input wrapped as {"json": …, "meta": …}
    Then the answer is a 400 with the handled code client_outdated
    And one info line says an outdated client was refused, with nothing at error

  @unit
  Scenario: A plain JSON call is untouched by the outdated-client check
    Given a procedure whose input is a plain object
    When this release's client calls it with plain JSON input
    Then the procedure runs on that input

  @unit
  Scenario: A live subscription opened with the old envelope is told its page is out of date
    Given a live subscription procedure
    When an old client opens it with its input wrapped as {"json": …}
    Then the channel answers a 400 with the handled code client_outdated before any session is resolved
    And one info line says an outdated client was refused, with nothing at error

  @unit
  Scenario: A live subscription opened with plain JSON input opens as before
    Given a live subscription procedure
    When this release's client opens it with plain JSON input
    Then the stream opens

  @unit
  Scenario: A handled error that renders its own body carries it on data.cause
    Given a procedure throws a handled error that renders its own cause body
    When the client calls that procedure
    Then the tRPC error's data.cause is that body
    And the process names no module error to put it there

  @unit
  Scenario: A no-permission check on a procedure with no .input() runs instead of crashing
    Given a procedure that declares no permission and no .input()
    When it is called, so tRPC hands its check an undefined input rather than an object
    Then the check passes the call on to the handler instead of throwing

  @unit
  Scenario: A mutation declared as audited against its organization records the organization
    Given a mutation whose input names a project, declared as audited against the organization via projectId
    When an authenticated caller's call finishes, answered or refused by its handler
    Then the row its audit trail writes names the organization that holds the project as its organization and its target, beside the project
    And a declaration naming a field its input does not carry, made on a query, or made twice, is refused where it is written
    And a process that cannot say which organization holds a project is refused at the mount, naming the procedure

  @unit
  Scenario: A recorded mutation keeps where it came from and who really made it
    Given a signed-in caller's mutation is answered through the tRPC door
    When its audit row is written
    Then the row carries the address the door resolved for the request and the caller's user agent, as on main
    And under an impersonation the operator is named in the row's actor column as well as its metadata

  @unit
  Scenario: A mutation that audits itself is recorded once
    Given a mutation whose service writes its own audit rows, such as an organization's joining setting, declared withoutAudit with the reason
    When it is answered
    Then the generic audit row stands down, so the change is not recorded twice
    And every other mutation still writes the generic row
    And withoutAudit with an empty reason, on a query, twice or beside withAudit is refused when the router is declared

  @unit
  Scenario: A mutation that audits itself is recorded once, refused or answered
    Given a mutation declared withoutAudit because its service records its own rows, refusals included
    When its service refuses the call
    Then no generic failed-call row is written beside the service's row
    And a refusal at the door, before the service runs, still writes the one generic row
    And a mutation declared withoutAudit with refusals "generic", whose service records only what it changed, still gets the generic row for a refusal
    And a mutation that writes the generic row records a refusal by its handler once, not twice

  @unit
  Scenario: A procedure chooses its permission from its parsed input
    Given a procedure whose permission depends on a value its input carries, such as the tier a scope names
    When it declares a map from each value of that field to the permission it asks, and the tier and input field of the scope it is asked at (Alex, 2026-10-05, E3)
    Then the permission the value chose is asked before the handler, at the scope its entry names, else at the procedure's own scope field
    And a caller lacking it is refused with permission_denied naming that permission, and the handler never runs
    And a blank scope id is the caller's validation error
    And a map whose keys are not exactly the values the field parses as, or an entry naming a tier that cannot grant its permission, is refused where it is written, and by the compiler where the input is known

  @unit
  Scenario: A procedure's handler is handed the organization holding the scope its door asked at
    Given a procedure whose permission is asked at a project, a team or an organization its input names
    When an authenticated caller passes the door (Alex, 2026-10-06, lineage D1)
    Then the handler's scope names the tier and id the permission was asked at, and the organization holding it
    And the organization holding a project or team is asked of authz once per call, and an organization is its own
    And a door that cannot say which organization holds the scope hands a null organization rather than a guess
    And a procedure the door resolved no scope for is handed none

  @unit
  Scenario: A procedure asks whether its tenant holds a named plan capability
    Given a procedure declares that its tenant must hold the webhook endpoints capability (Alex, 2026-10-05, E6)
    When a caller the access check admitted reaches it
    Then the plan is asked about that capability by name, at the scope access resolved
    And a tenant without it is refused with the refusal the process gives for that capability, before the handler

  @unit
  Scenario: A procedure asks a platform-tier permission of the operator's grant
    Given a procedure declares a platform-tier permission at the platform (Alex, 2026-10-05, E4)
    When a caller holding that permission at the platform calls it
    Then the platform question is asked before the handler, of the operator behind an impersonated caller where there is one, except ops:manage
    And a caller lacking it is refused FORBIDDEN permission_denied, and a hidden procedure answers NOT_FOUND not_found to a caller lacking it and to an anonymous one
    And a non-platform permission asked at the platform is refused by the compiler and where it is written
    And a process that cannot answer the platform question refuses the call, and the handler never runs

  @unit
  Scenario: An impersonated caller is never answered ops:manage at the platform
    Given an operator holding ops:view and ops:manage is impersonating another person (Alex, 2026-10-14)
    When they call a procedure that asks ops:manage at the platform
    Then it is refused as a caller lacking the permission, before the platform question is asked
    And a procedure that asks ops:view is still answered by the operator's own grant
    And the same operator signed in as themselves is answered as before

  @unit
  Scenario: A staff procedure hides from non-staff and refuses staff by name
    Given a procedure asks a write permission at the platform and hides from callers lacking a staff permission (Alex, 2026-10-06, Q42)
    When an anonymous caller, a caller lacking the staff permission and a staff caller lacking the write permission call it
    Then they are refused UNAUTHORIZED, NOT_FOUND not_found and FORBIDDEN permission_denied naming the write permission
    And a caller holding both runs the handler

  @unit
  Scenario: A procedure tells its module about a caller its door refused
    Given a procedure declares what its module does when the door refuses a caller (Alex, 2026-10-06, Q51)
    When the door refuses a caller
    Then the module is handed the parsed input and the refused caller before the refusal is answered
    And the caller is answered the door's refusal unchanged, and the handler never runs
    And a hook that fails fails the call, so a refusal is never answered unrecorded
    And a caller the door admits never reaches the hook
    And a hook on a procedure whose door refuses nobody is refused where it is written

  @unit
  Scenario: A strict page input accepts the direction an infinite query adds
    Given a query declares a strict input schema for one page of a list
    When the browser asks it for a page through an infinite query, which adds direction "forward" or "backward"
    Then the door drops that direction before the schema parses the input
    And any other unknown key is still refused
