Feature: Hono API endpoint authorization and tenant isolation
  As the LangWatch platform
  I need every HTTP API endpoint (the Hono routes used by SDKs, the CLI, the MCP
  server, and our own frontend) to declare and enforce an explicit access policy
  So that no caller can reach a resource without the right RBAC permission, and no
  caller can ever read or mutate data belonging to another organization or project.

  Background:
    The Hono API is the external/HTTP surface (distinct from tRPC, which the
    frontend uses with compile-time-checked permission middleware). Historically a
    Hono route enforced RBAC only if a developer remembered to chain
    requirePermission("resource:action") into the handler list — a positional,
    forgettable middleware with no compile-time or CI guarantee. This feature makes
    the access decision a mandatory, declared property of every route (the
    SecuredApp builder) and proves it with tests.

    Three credential families reach these endpoints:
      - project API keys / legacy project keys (SDKs, MCP) — project scope
      - organization API keys (admin tooling, project provisioning) — org scope
      - browser session cookies (our own frontend, e.g. experiment execution) — user scope
    Service-to-service routes (collector, otel, cron, gateway-internal, webhooks)
    authenticate with a shared secret or signature rather than RBAC.

  # ============================================================================
  Rule: Every mounted route declares an explicit access policy

    A route is registered through the secured app builder, whose verb methods are
    only reachable via `.access(policy)`. The policy is one of:
      requires(permission) | apiKeyPermission(permission) | anyAuthenticated() | publicEndpoint(reason) | internalSecret(reason) | handlerManagedAuth(reason)
    Omitting it is a TypeScript error. Bypassing the builder is caught by a CI test
    that introspects the fully composed router against the route registry. Every
    family is migrated, so there is no allowlist: every concrete endpoint must
    declare a policy.

    @unit
    Scenario: Registering a route without an access policy is a type error
      Given the secured app builder
      When a developer tries to register a verb route without calling access(policy) first
      Then the verb method does not exist on the bare app and the code fails to compile

    @unit
    Scenario: A versioned endpoint without an access policy fails the build
      Given a versioned route family built through the same REST service
      When an endpoint is registered without declaring a permission policy
      Then building the family raises rather than mounting an unclassified route

    @integration
    Scenario: The composed router has no route without a registered policy
      Given the fully composed API router from createApiRouter
      When every mounted concrete-method endpoint is enumerated
      Then each one is registered through SecuredApp with a declared policy
      And any route that bypassed the builder fails this assertion

    @integration
    Scenario: Every installed route declares a permission or a named exception
      Given the route registry of the booted API process
      When every installed route's policy is read
      Then each names at least one permission or carries a written reason for answering without one
      And the sweep names the method and path of every route that does neither

    @unit
    Scenario: A mounted route with no declared policy stops the boot
      Given the composed REST router of the API process
      When a route is mounted that the route registry does not carry
      Then the process refuses to finish booting
      And the refusal names the method and path of every such route
      # The CI cross-check only sees the composition the description task can
      # build. This is the same check on the router the process actually
      # serves, so a path CI never composed cannot answer unguarded.

    @unit
    Scenario: The REST host refuses to serve a route nothing declared
      Given a REST host with its declared families mounted
      When a route is added to its application outside any declaration
      Then the host refuses to start serving
      And the refusal names the method and path of that route
      # The check reads only the REST host's application: tRPC, websocket
      # and raw HTTP mount on their own, so it never refuses their routes.

    @unit
    Scenario: A tRPC procedure with no access declaration fails the sweep
      Given every procedure the process mounts
      When one carries no access declaration at all
      Then the declaration sweep fails and names that procedure
      # The sweep used to skip an undeclared procedure, so the one shape it
      # could say nothing about was the one it reported as fine.

    @integration
    Scenario: A public or internal route declares a documented reason
      Given the route registry
      When a route's policy is publicEndpoint, internalSecret, or handlerManagedAuth
      Then it carries a non-empty human-readable reason

    @unit
    Scenario: An API-key-ceiling route records its real required permission
      Given a public REST route guarded by the API-key ceiling
      When it is registered with apiKeyPermission instead of anyAuthenticated
      Then the route registry records the real permission, not "any authenticated"

    @unit
    Scenario: A canonical family refuses unauthenticated calls canonically
      Given a project-scoped app declaring the canonical error envelope
      When a request arrives with no credentials
      Then the response status is 401
      And the body is the canonical error envelope with code "missing_credentials"
      # Authentication runs beneath the family's own error handler, so this is
      # the layer that answers a flat body unless the envelope is threaded to it.

    @unit
    Scenario: A legacy family keeps the flat error body its consumers parse
      Given a project-scoped app that declares no envelope
      When a request arrives with no credentials
      Then the response status is 401
      And the body is the flat legacy error shape

    @unit
    Scenario: An any-method route enforces its policy on every method
      Given a route registered with .all and an internalSecret policy
      When the route is called with GET, POST, or DELETE
      Then the policy chain runs before the handler for each method

  # ============================================================================
  Rule: Every route says which credential class reaches it

    A project API key and an organization API key are not interchangeable, and
    the difference is invisible until a call is refused. An organization key
    reaches organization routes and, with X-Project-Id, project routes too; a
    valid project key cannot authenticate to an organization route at all, so
    no permission it holds makes any difference.

    So the credential class is a property of the route, derived from the app it
    is mounted on rather than declared by hand, and it is what the published
    API description tells an integrator.

    @unit
    Scenario: A route publishes the credential class it actually enforces
      Given routes mounted on the project, organization and service apps
      When each route's credential class is resolved
      Then it follows the app the route is mounted on
      And a handler that authenticates a browser session says so instead
      # Derived, not declared: a route cannot publish a credential class that
      # nothing enforces, and one added tomorrow is classified without anyone
      # remembering to.

    @unit
    Scenario: Every published operation states its own credential requirement
      Given the generated API description
      When an operation under a public REST surface is read
      Then it names the credential class its route enforces
      # A document-level default is a claim about every operation that does
      # not override it, and it claimed the project key for the
      # organization-scoped spend and webhook routes. An integrator following
      # the description got a refusal the description said was impossible.

    @unit
    Scenario: An operation no API client can authenticate is never published
      Given a route that authenticates a browser session or an internal secret
      When the API description is generated for it
      Then generation fails and names the operation
      # There is no scheme for either credential, because neither is something
      # a consumer of the public API holds. Publishing an empty requirement
      # would read as "no credential needed" and every generated client would
      # then emit an unauthenticated call.

    @integration
    Scenario: A project key on an organization endpoint is told exactly that
      Given a valid project API key
      When it calls an organization-scoped endpoint
      Then the refusal says the endpoint needs an organization API key
      And it names both the class required and the class presented

    @integration
    Scenario: A credential that resolves to nothing is not blamed on its class
      Given a token that matches no key at all
      When it calls an organization-scoped endpoint
      Then the refusal says only that the credential was not accepted
      # The one message this used to give asserted "project API keys cannot be
      # used here" at a typo and at a revoked key too, sending people to swap a
      # credential class that was never the problem. The class is named only
      # when the token really does resolve as the other class.

  # ============================================================================
  Rule: A caller without the route's permission is forbidden

    @integration
    Scenario: A project API key lacking the required permission is forbidden
      Given an API key whose grants hold only a view permission
      When I call a route that requires a different permission
      Then the response status is 403

    @integration
    Scenario: A read-only key cannot perform a write action
      Given an API key restricted to read-only permissions
      When I call a mutating endpoint that requires a write permission
      And the application is never asked to write
      Then the response status is 403

    @unit
    Scenario: A narrow API key cannot write model defaults with its owner's grants
      Given a read-only project API key whose owner administers the organization
      When it creates, updates or deletes a model-defaults config
      Then the request is refused with the API-key permission-denied code
      And the write never reaches the service
      # The service gates each named scope against the key's OWNING USER, so
      # without a ceiling on the route the key's scope capped nothing.

    @integration
    Scenario: An authorized key passes the permission gate
      Given an API key whose grants hold the required permission
      When I call the route
      Then the request is not rejected with 401 or 403

  # ============================================================================
  Rule: A route asks for the grain of the action it performs

    The permission hierarchy resolves create, update and delete out of manage,
    but never the other way round. A write route that asked for manage therefore
    refused every credential the product issues at a finer grain: a key scoped to
    "read and write scenarios" was declined a create it plainly held, and an
    assistant that could read everything could write nothing.

    So a write route asks for what it does. A create asks to create. An update
    asks to update. A RUN asks to create, because it produces a run and leaves
    the definition it ran untouched — running a suite is not administering it.
    Destruction asks for delete or manage, never for create or update, so a
    create-and-update credential never inherits the power to delete.

    Nobody loses access when a route moves to a finer grain: manage still implies
    it. Nobody gains access either, except a principal an administrator
    deliberately granted that finer permission.

    @integration
    Scenario: Every route still admits the roles that could already reach it
      Given the declared permission of every registered route
      When a principal holding that resource's manage permission is checked against each
      Then every route admits them

    @integration
    Scenario: A read-only role gains no write from a finer grain
      Given the declared permission of every registered route that is not a read
      When a project viewer is checked against each
      Then none of them admit the viewer

    @integration
    Scenario: Every declared permission is reachable by a built-in role
      Given the declared permission of every registered route
      When each is checked against the built-in administrator roles
      Then one of them grants it, so no route is unreachable by design

    @integration
    Scenario: Running a scenario suite does not require administering it
      Given a credential that may read and write scenarios but not administer them
      When it is checked against the suite run route
      Then it is admitted
      And it is still refused the route that archives the suite

  # ============================================================================
  Rule: An action asks for the same permission on every door

    The UI calls tRPC; SDKs, the CLI and the MCP server call REST. When the two
    doors of one action ask different grains, a credential is admitted on one
    and refused on the other for the same change. Evaluators, monitors, running
    an evaluator and triggers each ask the finest grain that names the action,
    on both doors: create asks create, update asks update, delete asks delete,
    and running an evaluator asks create, because it records a result.
    Moving manage to a finer grain removes nobody: manage still implies it.

    @unit
    Scenario: Creating an evaluator asks evaluations:create on both doors
      Given the evaluator create route and the evaluators.create procedure
      Then both ask for "evaluations:create"

    @unit
    Scenario: Updating an evaluator asks evaluations:update on both doors
      Given the evaluator update route and the evaluators.update procedure
      Then both ask for "evaluations:update"

    @unit
    Scenario: Deleting an evaluator asks evaluations:delete on both doors
      Given the evaluator delete route and the evaluators.delete procedure
      Then both ask for "evaluations:delete"

    @unit
    Scenario: Deleting a monitor asks evaluations:delete on both doors
      Given the monitor delete route and the monitors.delete procedure
      Then both ask for "evaluations:delete"

    @unit
    Scenario: Running an evaluator asks evaluations:create on every door
      Given the evaluate and guardrail routes and the evaluations.runEvaluation procedure
      Then each asks for "evaluations:create"

    @unit
    Scenario: Creating a trigger asks triggers:create on every door
      Given the trigger create route, the Slack trigger route and the automation.create procedure
      Then each asks for "triggers:create"

    @unit
    Scenario: Deleting a trigger asks triggers:delete on both doors
      Given the trigger delete route and the automation.deleteById procedure
      Then both ask for "triggers:delete"

    @unit
    Scenario: No built-in role loses an aligned action
      Given every permission the aligned routes and procedures ask
      When the built-in member and admin roles are checked against each
      Then both are admitted to every one, and the viewer to none

  # ============================================================================
  Rule: A credential for one tenant cannot reach another tenant's data

    @unit
    Scenario: A scoped key cannot be re-pointed at a project its grants do not reach
      Given a project API key bound to project A only
      When it names a sibling project B of the same organization in X-Project-Id
      Then the credential resolves to nothing and the request is unauthenticated
      # The organization was the only fence, and a project-scoped key that
      # named a sibling passed it. The key's own bindings are the fence now.

    @unit
    Scenario: A key reading stored bytes is pinned to the project it authenticated as
      Given a project API key authenticated on the stored-object byte route
      When it reads an object owned by another project
      Then it is refused and no bytes are read
      # Main's rule (Alex, 2026-09-30): the pin is the whole gate; no permission ceiling is asked.

    @unit
    Scenario: An organization or team key still selects a project it covers
      Given a project API key bound to an organization, or to a project's team
      When it names a project inside that scope in X-Project-Id
      Then the credential resolves to that project

    @integration
    Scenario: A key that reaches several projects and names none is told to name one
      Given an organization API key that reaches more than one project
      When it calls a project endpoint with no X-Project-Id
      Then the response status is 400 with code "project_required"
      And the message names the X-Project-Id header and the CLI's --project flag
      # A 401 invalid_credentials here sent the holder of a working key to rotate it.

    @unit
    Scenario: A token that stands for no key is still an invalid credential when it names no project
      Given a token no API key matches
      When it calls a project endpoint with no X-Project-Id
      Then the response status is 401 with code "invalid_credentials"

    @integration
    Scenario: A key for one organization cannot resolve another organization's project
      Given a project API key issued for organization B
      When I use it with the project id of organization A
      Then the response status is 401 and no data is returned

    @integration
    Scenario: A resource id from the body is verified against the authenticated tenant
      Given an endpoint that accepts a run id in its JSON body
      When the run belongs to a different project than the caller's credential
      Then the request is rejected with 404 before the run is acted upon

    @integration
    Scenario: A model-defaults config with no scope attachments is treated as not found
      Given a model-defaults config id that resolves to no scope attachments
      When an authenticated caller tries to update or delete it
      Then the response status is 404 and the per-scope write check never runs

  # ============================================================================
  Rule: Internal/service routes authenticate with a shared secret, fail-closed

    @unit
    Scenario: An unset internal secret denies all callers
      Given the internal shared secret is not configured
      When a credential-less request hits an internal route
      Then the request is denied

    @unit
    Scenario: A destructive scheduled job answers no caller
      Given the deployment declares no cron route
      Then the old-lambdas cleanup runs as a scheduled process manager, not as an HTTP route
      And there is no request a caller without the secret could make to it

  # ============================================================================
  Rule: A budget cannot be scoped to another organization's resource

    @unit
    Scenario: A team or project budget scoped to another organization is rejected
      Given a budget create request scoped to a team or project outside the caller's organization
      When the budget service processes it
      Then it rejects the request with a clear error and creates no budget

  # ============================================================================
  Rule: Experiments are authorized by their own permission, not workflows

    Experiments historically inherited workflows:view because they lived under
    the optimization studio. They now have a dedicated experiments:view /
    experiments:manage permission so a role can read or run experiments on
    prompts and agents without holding any workflow permission.

    @unit
    Scenario: Experiments use a dedicated permission decoupled from workflows
      Given the built-in team roles
      Then every role that can view workflows also has experiments:view
      And only roles that can manage workflows have experiments:manage

  # ============================================================================
  Rule: Product-managed credentials are not the customer's to read or change

    Some credentials are provisioned and retired by the product rather than by
    a human: the Langy virtual key, its stored secret, and the ephemeral
    per-chat Langy session API key. The settings UI badged and locked them, but
    that is presentation — the API is the boundary. Rotating a Langy virtual
    key was the sharp edge: it returns a fresh plaintext secret AND breaks
    Langy, because the gateway keeps authenticating against the secret Langy
    still holds. Denials report not-found rather than forbidden, so a response
    never confirms the credential exists.

    @unit
    Scenario: Product-managed virtual keys are absent from customer listings
      Given a project whose organization has an auto-provisioned Langy virtual key
      When a member lists the organization's virtual keys
      Then the Langy virtual key is not among them

    @unit
    Scenario Outline: Product-managed virtual keys refuse customer mutations
      Given a member holding the id of the auto-provisioned Langy virtual key
      When they call <operation> on it
      Then the request is rejected as not found
      And the key is left untouched

      Examples:
        | operation |
        | update    |
        | rotate    |
        | revoke    |

    @unit
    Scenario: The ephemeral Langy session key cannot be renamed or revoked
      Given a member holding the id of a live Langy session API key
      When they try to rename or revoke it
      Then the request is rejected as not found
      And the turn authenticating with that key keeps working

    @unit
    Scenario: The stored Langy virtual-key secret is hidden and immutable
      Given a project with an auto-provisioned Langy virtual key
      When a member lists the project's secrets
      Then the Langy virtual-key secret is not among them
      And deleting or overwriting it by id is rejected as not found

  # ============================================================================
  Rule: Running Langy is a write, not a read

    Langy used to hang off `evaluations:view`, so a read-only viewer could
    start a turn — which provisions credentials, spawns an OpenCode worker and
    spends the project's model budget. It now has its own permission family:
    view to read conversations, create to start or continue a turn, update to
    rename, delete to archive. Manage is org-tier as well, where it gates the
    Langy surfaces an admin configures. The organization's GitHub connection is
    not one of them any more: it belongs to the organization rather than to
    Langy, so organization management gates it
    (modules/integration/specs/github-connection.feature).

    Granted from MEMBER upward and to org admins; below that, nothing. The
    permission grain is not what keeps Langy scarce — the rollout flag is — so
    it draws the line at "can this person act on the project at all".

    @unit
    Scenario: Below member, Langy is not granted at all
      Given a project VIEWER
      Then they hold no Langy permission
      And the Langy panel does not render for them

    @unit
    Scenario: A member can run Langy but cannot administer it
      Given a project MEMBER
      Then they may start a turn, rename, and archive
      But they may not administer Langy

    @unit
    Scenario: Changing the organization's GitHub connection is admin-only
      Given an organization member who is not an admin
      When they try to change the organization's GitHub connection
      Then the request is refused
      And no repository name is read for that organization

    @unit
    Scenario: The demo project refuses Langy on every surface
      Given any authenticated user on the demo project
      When they read the Langy egress allow-list or open the panel
      Then the request is refused
