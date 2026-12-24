# ADR: modules/share/adrs/001-share-service-boundary.md

Feature: Share a trace behind a secret, scoped, expiring link
  As an operator who wants to show a trace to someone
  I want a share link whose secret token is the only thing that grants access
  So that access cannot be gained by guessing trace IDs, and I can scope and
  time-box who sees it

  Background:
    Given I am logged into a project with trace sharing enabled

  Rule: A share link is created from a trace and carries an unguessable token

    @integration
    Scenario: Creating a share link for a trace mints a high-entropy token
      Given I am viewing a trace in the new Trace Explorer
      When I create a share link for the trace
      Then a link containing a high-entropy secret token is returned
      And the token is at least 128 bits of entropy
      And the link resolves to that trace for anyone who holds it

    @unit
    Scenario: A share link covers the trace alone
      Given I am viewing a trace that belongs to a thread
      When I create a share link for it
      Then the link records no conversation

    @integration @unimplemented
    Scenario: The same trace can have multiple concurrent links
      Given I have already created one share link for a trace
      When I create a second share link with a different visibility
      Then both links exist and resolve independently

  Rule: A link made through the API works as one made in the app does

    # `POST /api/trace/{id}/share`, called with an API key, a CLI login or a project's old key.

    @integration
    Scenario: The path the API answers opens the trace
      Given a trace in a shared project
      When it is shared through the API
      Then the answer is a status and a path, and the path carries the link's secret token
      And opening that path opens the trace, for a visitor and for a signed-in person

    @integration
    Scenario: The API records who made the link
      When a trace is shared through the API with a person's key, with their CLI login, with a key that has no user and with the project's old key
      Then the first two links name that person as their maker
      And the other two name nobody
      And a maker named in the request body is not read

    @integration
    Scenario: A key that may share but not view makes no link
      Given a restricted key that may share traces and may not view them
      When it shares a trace through the API
      Then it is refused for the permission to view traces, and no link is made

    @integration
    Scenario: A staff access key makes no link
      Given a staff access key with everything an operator may approve
      When it shares a trace through the API, in a shared or in a personal project
      Then it is refused for the permission to share traces, and no link is made

    @integration
    Scenario: A shared project's old key still makes links
      When the old key of a shared project shares a trace through the API
      Then the link is made and opens

    @integration
    Scenario: Each call through the API makes a link of its own
      Given Alice shared a trace through the API
      When Bob shares the same trace through the API
      Then Bob gets a link of his own
      And Alice's link keeps its maker, its visibility and its token, and still opens

    @integration
    Scenario: A link of a shared project outlives its maker's access
      Given a member of a shared project shared a trace through the API
      When that member loses access to the project
      Then the link still opens, as one made in the app does

    @integration
    Scenario: A visitor sees no content, cost field or span data the link's maker may not
      Given a member who may not see captured input, captured output or costs
      When they share a trace through the API, or in the app
      Then a visitor who opens the link sees no input and no output, and the cost fields are hidden
      And no more of the span data than the member and their key read themselves
      And a full member who opens it sees no input and no output there either, and the cost fields they may see in the project

    @integration
    Scenario: A visitor sees no content, cost field or span data the key that made the link may not
      Given a full member's key that may only share and view traces
      When it shares a trace through the API
      Then a visitor who opens the link sees the input and the output, as the key does, and the cost fields are hidden
      And no more of the span data than the key reads through the API

    @integration
    Scenario: A link's token stays out of what we record of the call
      When a trace is shared through the API
      Then the audit row names the trace and the project, and does not carry the token

  Rule: Visibility scopes who may resolve a link

    @integration
    Scenario: A public link resolves for an anonymous viewer
      Given a share link with public visibility
      When an unauthenticated person opens the link
      Then they can view the trace

    @integration
    Scenario: An organization link requires a member of the same organization
      Given a share link with organization visibility
      When an unauthenticated person opens the link
      Then access is denied
      When a member of a different organization opens the link
      Then access is denied
      When a member of the same organization opens the link
      Then they can view the trace

    @integration
    Scenario: A project link requires a member of the same project
      Given a share link with project visibility
      When a member of the project but not the sharer opens the link
      Then they can view the trace
      When a member of the organization outside the project opens the link
      Then access is denied

  Rule: A public link shows the trace's outside pictures without opening the image proxy to everyone

    @unit
    Scenario: A shared trace hands its viewer a short-lived signed address for each outside picture
      Given a share link with public visibility for a trace whose content names a picture at an outside address
      When an unauthenticated person opens the link
      Then the payload carries, for that address, a share picture address sealed for that address and that share
      And the sealed address lapses after an hour, or when the link expires if that comes first

    @integration
    Scenario: An anonymous viewer of a public link sees the trace's outside pictures
      Given a share link with public visibility for a trace that shows a picture from an outside address
      When an unauthenticated person opens the link
      Then the picture is drawn from the signed image proxy address the payload carries
      And not from the signed-in image proxy address, which refuses them

    @integration
    Scenario: A titled markdown picture in a shared trace still loads from its signed address
      Given a share link with public visibility for a trace whose markdown shows a picture with a title
      When an unauthenticated person opens the link
      Then the picture is drawn from the signed image proxy address for its source alone

    @integration
    Scenario: A message's picture at an outside address in a shared trace loads from its signed address
      Given a share link with public visibility for a trace whose message shows a picture part at an outside address
      When an unauthenticated person opens the link and reads the conversation
      Then the picture is drawn from the signed image proxy address the payload carries for that address
      And so it stops loading once the link is turned off or expires

    @unit
    Scenario: A message's picture whose address holds brackets keeps its signed address
      Given a share link with public visibility for a trace whose message shows a picture at an outside address holding brackets, such as "Cat_(sleeping).png"
      When an unauthenticated person opens the link
      Then the payload carries a signed address for that whole address, not for the part before the bracket

    @integration
    Scenario: A turned-off link's outside pictures stop loading at once
      Given a share link whose page handed its viewer a picture address
      When the link is revoked, either trace sharing switch is turned off with the links kept paused, or its project is archived
      Then the picture address answers 401 "unauthorized" on its next ask
      And the outside picture is not relayed
      And the link's page hands out no picture address

    @integration
    Scenario: An expired link's outside pictures stop loading at once
      Given a share link that expires in ten minutes, whose page handed its viewer a picture address
      When the link expires
      Then the picture address answers 401 "unauthorized" from that moment
      And every picture address the page hands out lapses no later than the link

    @integration
    Scenario: A share picture asked past its allowance is refused before the link is read
      Given a picture address a share page handed its viewer
      When one network address, or all callers of that link together, ask for it past the minute's allowance
      Then the picture address answers 429 "image_proxy_rate_limited" with a Retry-After header
      And the link is not read and the outside picture is not relayed
      And each ask is counted against the network address the door resolved for it

  Rule: Links expire by time or by view count

    @unit
    Scenario: A link created with an expiry from the share dialog is minted with that expiry
      Given I am viewing a trace in the new Trace Explorer
      When I create a share link that expires in one hour
      Then the link is created
      And it expires at the instant I chose

    @integration
    Scenario: A timed link stops resolving after its expiry
      Given a share link that expires in the past
      When someone opens the link
      Then access is denied because the link has expired

    @integration
    Scenario: A single-view link resolves exactly once
      Given a share link with a maximum of one view
      When someone opens the link for the first time
      Then they can view the trace
      When the link is opened again afterwards
      Then access is denied because the link has been consumed

    @unit
    Scenario: Simultaneous opens cannot beat the view cap
      Given a share link with a maximum of one view
      When two viewers open the link at the same moment
      Then at most one of them is granted access

    @unit
    Scenario: A viewer refreshing a single-view link keeps access
      Given a share link with a maximum of one view
      And a viewer who has already opened it
      When that same viewer reloads the link shortly afterwards
      Then they still see the trace
      And no further view is counted

    @unit
    Scenario: A different viewer cannot reuse someone else's viewing
      Given a share link with a maximum of one view that a viewer has opened
      When a different viewer opens the link
      Then access is denied because the link has been consumed

    @unit
    Scenario: Only a counted viewing is remembered
      Given a share link with a maximum of one view that a viewer has opened
      When the link is opened by that viewer and by a different one
      Then only the viewer whose viewing was counted sees the trace

    @integration
    Scenario: One viewing session counts as a single view
      Given a share link with a maximum of one view
      When a viewer opens the link and the page loads the trace, its spans, evaluations and annotations
      Then the view is counted once, not once per underlying request

    @integration
    Scenario: A link with no expiry and no view cap resolves indefinitely
      Given a share link with no expiry and no view cap
      When someone opens the link repeatedly
      Then they can view the trace each time

  Rule: The anonymous surface is bounded in cost

    @unit
    Scenario: Opening a shared link too often is refused for a moment
      Given a share link opened far more often than a person would
      When the next request arrives inside the same window
      Then it is refused as too frequent
      And the link itself remains valid

    @unit
    Scenario: A very large trace shares its timeline without every step's detail
      Given a shared trace with more steps than one payload may carry
      When a holder opens the link
      Then the timeline is complete
      And step-by-step detail covers only the first steps
      And the viewer is told the detail was limited

    @unit
    Scenario: Two viewers with different redactions never see each other's payload
      Given two viewers of the same link whose permissions differ
      When both open the link
      Then each is served the payload built for their own permissions

  Rule: Only someone who may view a trace may share it or list its links

    # A link shows the trace, so making one or reading the list asks to share and to view traces.
    # A thread is read under the same view permission as its traces.

    @unit
    Scenario: A member who may share traces but not view them makes no link
      Given a member whose role may share traces and may not view them
      When they create a share link for a trace
      Then they are refused at the door
      And no link, no grant and no pin is written

    @unit
    Scenario: A member who may share traces but not view them is shown no links
      Given a member whose role may share traces and may not view them
      When they ask for the share links of a trace or of a thread
      Then they are refused at the door, and no link is read

    @unit
    Scenario: A member who may share and view traces still makes and lists links
      Given a member whose role may share and view traces
      When they create a share link for a trace and ask for its links
      Then the link is made in their name
      And the links of a trace or of a thread are answered

    @integration
    Scenario: The Share button is offered only to a member who may share and view traces
      Given the trace drawer is open
      When the member may share and view traces
      Then the header offers the Share button
      But a member who may only share, or only view, is offered no Share button

  Rule: Authorization is by token possession, not by resource existence

    @integration
    Scenario: Knowing a shared trace's id is not enough to read it
      Given a trace that has an active public share link
      When an anonymous caller presents the trace id in place of the token
      Then access is denied as not found

    @integration
    Scenario: A revoked link stops resolving
      Given an active share link for a trace
      When the sharer revokes the link
      Then opening the link afterwards is denied

    @unit
    Scenario: Active shares own their pin annotation
      Given a trace held out of retention because it is shared
      When someone unpins that trace by hand while a share is still active
      Then the unpin is refused
      And no retention pin is removed

  Rule: The plan visibility window and content redaction still apply to shared views

    @integration
    Scenario: A shared view cannot see beyond the project's data-retention window
      Given a project whose visibility window cuts off older traces
      And a public share link for a trace
      When a viewer opens the link
      Then the trace and span reads are bounded by the same window the app applies

    @integration
    Scenario: An anonymous viewer is never shown costs
      Given a public share link for a trace with recorded costs
      When an unauthenticated person opens the link
      Then the trace is shown without any cost figures

    @integration
    Scenario: A member resolving a scoped link sees costs only if they may in-app
      Given an organization share link for a trace with recorded costs
      When a member who may view costs opens the link
      Then the costs are shown
      When a member who may not view costs opens the link
      Then the trace is shown without any cost figures

    @unit
    Scenario: Evaluator output never reveals content the viewer may not see
      Given a trace whose evaluations quote the trace's input and output in their explanations
      And a viewer who may not see the trace's captured content
      When the shared trace is resolved for that viewer
      Then the evaluation verdicts are shown without their explanations
      And no evaluator error stacktrace is ever included in a shared payload

  Rule: The anonymous surface stays exactly one endpoint

    @unimplemented
    Scenario: Adding a new public endpoint is a deliberate, reviewed act
      Given the API's full procedure map
      When the public (unauthenticated) procedures are enumerated
      Then they match the reviewed allowlist exactly
      And introducing a new public procedure fails the suite until the allowlist is updated

  Rule: A trace-scoped link does not unlock the surrounding conversation

    @unit
    Scenario: A shared link never reveals the surrounding conversation
      Given a share link for a trace that belongs to a thread
      When the holder opens the link
      Then the payload carries no conversation

    @unit
    Scenario: A shared link never reveals which API key sent the trace
      Given a share link for a trace ingested with a project API key
      When the holder opens the link
      Then the payload carries no API key identifier

    # A braid (ADR-201) shows another project's spans to that project's own
    # members; it never reaches past them to a link's holder.
    @integration @unimplemented
    Scenario: A shared link shows only the project's own spans, never braided ones
      Given a share link for a trace that holds spans braided in from another project
      When the holder opens the link
      Then the payload carries only the sharing project's own spans

  Rule: The shared link renders the new Trace Explorer, read-only

    @integration
    Scenario: A shared trace opens in the new Trace Explorer surface
      Given a public share link for a trace
      When an unauthenticated person opens the link
      Then they see the trace in the new Trace Explorer, filling the page
      And there is no drawer chrome to close, resize or dock

    @integration @unimplemented
    Scenario: The shared view offers nothing that needs an account
      Given a public share link for a trace
      When an unauthenticated person opens the link
      Then they cannot rename the trace
      And they cannot pin it, share it, or add it to a dataset
      And no request is made that requires them to be signed in

    @integration
    Scenario: One page load counts as one view
      Given a share link with a maximum of one view
      When a viewer opens the link once
      Then exactly one view is counted
      And the trace is shown

  Rule: A link's view budget survives its organization moving onto the engine

    @integration
    Scenario: A cut-over organization's share link consumes its remaining budget
      Given a share link capped at two views that has already been opened once
      And its organization is now served by the authorization engine
      When a visitor presents the link
      Then the view is allowed and the view budget is now exhausted
      And the next visitor presenting it is refused

    @integration
    Scenario: An exhausted share link stays exhausted after cutover
      Given a share link whose view cap was already reached
      And its organization is now served by the authorization engine
      When a visitor presents the link
      Then the link grants nothing

    @unit
    Scenario: A cut-over organization's new share link answers the link alone
      Given an organization served by the authorization engine
      When a member creates a share link for a trace
      Then the answer is the link as the share contract declares it, with no project context

    @unit @integration
    Scenario: A new share link is answered once its row is there
      Given an organization served by the authorization engine
      When a member creates a share link and its row lands a moment after its grant
      Then the call waits for the row and answers the link, and makes no second one

    @unit @integration
    Scenario: A share link whose row never came is taken back
      Given an organization served by the authorization engine
      When a member creates a share link and its row does not land in time
      Then the call fails and the link is revoked
      And a row that lands later is removed, so no link is left that nobody was told of

  Rule: Legacy links keep working; the legacy UI no longer offers sharing

    @integration @unimplemented
    Scenario: An existing pre-migration share URL still resolves
      Given a share link that existed before the redesign
      When someone opens its original /share/<id> URL
      Then they can view the trace

    @integration @unimplemented
    Scenario: The legacy trace drawer has no Share affordance
      Given I am viewing a trace in the legacy trace drawer
      Then there is no Share button

  Rule: The kill switch works at both the organization and project level

    @integration
    Scenario: No link is written while trace sharing is off
      Given a project, or its organization, with trace sharing off
      When a trace is shared by somebody who may
      Then the share is refused, and no link, no grant and no pin is written

    @integration
    Scenario: Disabling trace sharing for a project revokes all its links
      Given a project with several active trace share links
      When an admin disables trace sharing for the project
      Then none of the existing links resolve
      And no new share links can be created

    @unit
    Scenario: Turning sharing off and revoking the links removes them for good
      Given a project with two trace share links
      When an admin turns trace sharing off and chooses "Revoke 2 links"
      Then share revokes every trace link of that project
      And turning sharing back on brings none of them back

    @unit
    Scenario: Turning sharing off and keeping the links paused leaves them in place
      Given a project with trace share links
      When an admin turns trace sharing off and chooses "Keep links paused"
      Then project records the choice on its trace sharing disabled fact
      And share leaves every link in place, unresolvable until sharing is on again

    @integration @unimplemented
    Scenario: Turning sharing off with no links asks nothing
      Given a project with no trace share links
      When an admin turns trace sharing off
      Then no revoke question is shown

    @unit
    Scenario: Turning sharing off in Ops goes through project's sharing door
      Given an operator editing a project in Ops
      When the operator turns trace sharing off
      Then project switches it and records its fact, with the operator's revoke choice
      And the generic admin write never carries the sharing field

    @unit
    Scenario: project's trace sharing disabled fact revokes that project's trace links
      Given the share_trace_sharing_revocation pipeline over two projects with trace share links
      When project records trace sharing disabled for one of them
      Then share revokes every trace link of that project from its own side
      And the other project's links stay

    @unit
    Scenario: a redelivered trace sharing disabled fact is harmless
      Given the share_trace_sharing_revocation pipeline
      When the same trace sharing disabled fact is delivered twice
      Then both deliveries share one deduplication identity
      And the second delivery revokes nothing and does not fail

    @unit
    Scenario: organization's trace sharing disabled fact revokes the trace links of each listed project
      Given the share_trace_sharing_revocation pipeline over projects with trace share links
      When organization records trace sharing disabled naming some of those projects
      Then share revokes every trace link of each named project from its own side
      And the links of projects the fact does not name stay

    @unit
    Scenario: a redelivered organization trace sharing disabled fact is harmless
      Given the share_trace_sharing_revocation pipeline
      When the same organization trace sharing disabled fact is delivered twice
      Then both deliveries share one deduplication identity
      And the second delivery revokes nothing and does not fail

    @integration
    Scenario: Disabling trace sharing for the organization disables it everywhere
      Given an organization with trace sharing enabled
      And two projects in that organization, each with active trace share links
      When an admin disables trace sharing for the organization
      Then none of the existing links in either project resolve
      And no new share links can be created in either project

    @unit
    Scenario: A link is resolvable only while both org and project allow sharing
      Given an active public share link for a trace
      When the organization has trace sharing disabled
      Then the link does not resolve, exactly as a bad token would not
      When the organization allows sharing but the project has it disabled
      Then the link does not resolve, exactly as a bad token would not
      When both the organization and the project allow sharing
      Then the link resolves
