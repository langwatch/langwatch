# Decisions: dev/docs/adr/201-braids-show-matching-spans-in-another-projects-traces.md
# (ADR-201) sections 5 to 7. The braid itself: modules/authz/specs/braids.feature.
# Design: dev/docs/plans/braids/braids-prototype.html, steps 5 and 6.
#
# Vocabulary, used exactly:
#   braided span  an owner project's span shown in a reader project's trace through a braid
#   owner         the project that recorded the span; reader, the project showing it
#
# Scenarios still @unimplemented carry the level their binding is expected at, and the
# pull request that builds it binds it.

@trace @braids
Feature: Braided spans in the reader's traces
  As a member of a project whose agents call agents in other projects
  I want the spans other projects braid into mine to show inside my traces
  So that I can follow a call all the way down without leaving my project

  Background:
    Given plain projects "orchestrator" and "specialists" in one Enterprise organisation
    And a live braid from "specialists" into "orchestrator" with the condition attributes["orchestrator"] == "web"
    And a member named sam of "orchestrator" who is not a member of "specialists"

  Rule: Braided spans appear only in traces the reader already has

    @integration
    Scenario: A reader's trace shows the owner's matching spans
      Given an "orchestrator" trace whose call into "specialists" recorded spans under the same trace id
      When sam opens the trace
      Then the "specialists" spans carrying orchestrator "web" appear in the trace
      And each sits under its parent span as it ran

    @integration
    Scenario: Owner spans that do not match never reach the reader
      Given an "orchestrator" trace whose "specialists" spans carry orchestrator "web" and orchestrator "app"
      When sam opens the trace
      Then only the spans carrying orchestrator "web" are read for "orchestrator"

    @integration
    Scenario: A trace only the owner holds is not listed for the reader
      Given a "specialists" trace that "orchestrator" recorded nothing in
      When sam lists or searches "orchestrator" traces
      Then that trace is not listed
      And opening its id from "orchestrator" is answered as not found
      And a trace "orchestrator" holds only by sharing its trace id, with no span linked to a "specialists" span, shows no "specialists" span

    @integration
    Scenario: A reader span sharing only the trace id with the owner shows no owner span
      Given an "orchestrator" span and matching "specialists" spans under one trace id
      And no "orchestrator" span is the parent or the child of a "specialists" span
      When sam opens the trace
      Then no "specialists" span appears

    @integration
    Scenario: A reader span linked as parent or child of an owner span shows the matching owner spans
      Given an "orchestrator" span that is the parent of a "specialists" span in one trace
      And "specialists" spans deeper in that trace, some matching the condition and some not
      When sam opens the trace
      Then every matching "specialists" span in the trace appears, not only the linked one
      And the same holds when the "specialists" span is the parent and the "orchestrator" span its child

    @integration
    Scenario: A forged reader span reusing a known trace id but an unknown span id shows nothing
      Given a "specialists" trace that "orchestrator" recorded nothing in
      And someone with the "orchestrator" ingest key sends one span under that trace id, with a span id and parent span id of its own choosing
      When sam opens the trace
      Then no "specialists" span appears

    @integration
    Scenario: A reader span with an empty or all-zero span id links to nothing
      Given a "specialists" trace whose root span has no parent
      And someone with the "orchestrator" ingest key sends one span under that trace id with an empty span id
      And another with the all-zero span id "0000000000000000"
      When sam opens either trace
      Then no "specialists" span appears
      And an empty or all-zero span id or parent span id never equals any span on either side

    @integration
    Scenario: A call that returns to the reader holds the trace across every hop
      Given an "orchestrator" span that calls "specialists", whose span calls "orchestrator" again in the same trace
      When sam opens the trace
      Then the matching "specialists" spans appear between the two "orchestrator" hops

    # A chain of owners is held hop by hop, each hop through its own braid (decided by Alex,
    # 2026-11-18). A braid's grant still never passes on to a third project (braids.feature).

    @integration
    Scenario: An owner called by another braided owner is held through it
      Given a third project "search" with a live braid into "orchestrator" with no condition
      And an "orchestrator" span that calls "specialists", whose span calls "search", in one trace
      And no "search" span is the parent or the child of an "orchestrator" span
      When sam opens the trace
      Then the matching "specialists" spans and the "search" spans appear

    @integration
    Scenario: An owner whose caller does not braid into the reader stays hidden
      Given a third project "search" with a live braid into "orchestrator", and no braid from "specialists"
      And an "orchestrator" span that calls "specialists", whose span calls "search", in one trace
      When sam opens the trace
      Then no "specialists" span and no "search" span appears

    @integration
    Scenario: A project that braids nothing into the reader breaks the chain
      Given a third project "search" with a live braid into "orchestrator" with no condition
      And a project "billing" with no braid into "orchestrator"
      And an "orchestrator" span that calls "specialists", which calls "billing", which calls "search", in one trace
      When sam opens the trace
      Then the matching "specialists" spans appear
      And no "billing" span and no "search" span appears

    @integration
    Scenario: An owner past the hop bound stays hidden
      Given five owner projects, each with a live braid into "orchestrator" with no condition
      And an "orchestrator" span that calls the first, each calling the next, in one trace
      When sam opens the trace
      Then the spans of the first four owners appear
      And no span of the fifth owner appears

    @integration
    Scenario: A chain that returns to the reader holds every braided owner on it
      Given a third project "search" with a live braid into "orchestrator" with no condition
      And a "search" span that calls "specialists", whose span calls "orchestrator", in one trace
      When sam opens the trace
      Then the matching "specialists" spans and the "search" spans appear

    @integration
    Scenario: Spans are matched per owner by trace id
      Given a third project "search" braided into "orchestrator"
      And "specialists" and "search" each hold spans under the trace id of one "orchestrator" trace
      When sam opens the trace
      Then each owner's matching spans appear, each under its own project

    @integration
    Scenario: The condition is applied to each span's latest version
      Given a "specialists" span that matched the condition until a later version of it stopped matching
      When sam opens the trace
      Then the span does not appear

    @integration
    Scenario: Spans outside the braid's data window do not appear
      Given a braid whose data starts on 1 October
      And an "orchestrator" trace holding matching "specialists" spans from before and after 1 October
      When sam opens the trace
      Then only the spans from 1 October onwards appear

    @integration
    Scenario: Two braids on one pair show spans matching either, each inside its own window
      Given a second live braid from "specialists" into "orchestrator" with the condition name == "payments_agent" and data from 1 October
      And an "orchestrator" trace holding "specialists" spans that match only the first braid, only the second, and neither
      When sam opens the trace
      Then the spans matching either braid appear
      And a span matching only the second braid appears only when it started on or after 1 October

    @unit
    Scenario: Two projects holding the same span id show both spans
      Given "orchestrator" and "specialists" each hold a span with the same span id in one trace
      When the trace is read for "orchestrator"
      Then both spans are returned, each naming its owning project

    @integration
    Scenario: A braided span's large body is read from its owning project
      Given a matching "specialists" span whose input was stored apart because of its size
      When sam opens that span
      Then its input is read from where "specialists" stored it

    @unit
    Scenario: Selecting a braided span reads it from its owner
      Given "orchestrator" and "specialists" each hold spans in one trace
      When sam selects a "specialists" span in the trace
      Then the span is read from "specialists"
      And selecting a span id that "orchestrator" also holds reads the "orchestrator" span

    @unit
    Scenario: The fence shows owner spans only in traces the reader holds
      Given a "specialists" trace that "orchestrator" recorded nothing in, with spans matching the condition
      When any span read for "orchestrator" is fenced
      Then the fence admits a "specialists" span only in a trace where an "orchestrator" span and a "specialists" span are parent and child, either way, or where the link runs through owners braided into "orchestrator"
      And a shared trace id alone holds nothing
      And that check is the fence's own, with "orchestrator" and the braid owners bound as parameters

    @unit
    Scenario: A chain of braided owners is held hop by hop up to the bound
      When any span read for "orchestrator" is fenced under braids
      Then the held set follows owner spans linked to the reader's spans, then to the spans of owners already held, one hop at a time
      And it stops after BRAID_HELD_MAX_HOPS owner hops, with no "or" inside any of its selects

    @unit
    Scenario: A plain tenant marker under a braids fence is refused
      Given a span read whose statement selects rows through a plain tenant marker
      When it is read for "orchestrator" under the braid
      Then the statement is refused by name and nothing is sent
      And a latest-version election is accepted only in the WHERE of a select the conditions fence

    @unit
    Scenario: The latest-version election is only ever AND-ed into the fenced select
      Given a span read whose latest-version election follows its conditions marker
      When the terms between them are joined by OR, put the election under NOT, or open a group around it
      Then the statement is refused as a loose latest-version marker
      And terms joined by AND alone, as every trace repository writes them, still render

    @unit
    Scenario: Nothing after the latest-version election can negate or widen it
      Given a span read whose latest-version election is AND-ed into the fenced select
      When the election is compared, negated or OR-ed by what follows it, or its own select filters more than keys and versions
      Then the statement is refused as a loose latest-version marker
      And AND-ed terms, the end of the WHERE or the enclosing select's close, as every trace repository writes them, still render

    @unit
    Scenario: A braid's activity counts only spans in traces the reader holds
      Given matching "specialists" spans in traces "orchestrator" holds and in traces it does not
      When the "orchestrator" Braids page counts the braid's activity
      Then only the spans in traces "orchestrator" holds are counted

  Rule: Braids reach a read only once the Enterprise plan check honoured them

    @unit
    Scenario: A proof the plan check never honoured shows no braided spans in any read
      Given sam's proof carries the braid but never passed the trace module's plan check
      When any read resource is fenced for "orchestrator" with that proof
      Then no "specialists" span, window or condition reaches the statement
      And the read is fenced and keyed exactly as a proof without the braid

    @unit
    Scenario: A proof the plan check honoured shows the braided spans
      Given the trace module's plan check honoured sam's braids on the Enterprise plan
      When a span read is fenced for "orchestrator"
      Then the "specialists" spans matching the condition are admitted
      And every other read resource still fences without them

    @unit
    Scenario: Only span reads take a braid's windows, and every read names each window type
      Given the read resources the ClickHouse fence knows
      When each one's treatment of trace, span and log windows is read
      Then every resource names all three, with no default
      And the resources that apply span windows are exactly the span read

    @unit
    Scenario: Across every read resource, a braid grant reaches only the span read
      Given sam's honoured proof carries the braid, and an own grant holding every proof-bearing permission
      When each read resource the ClickHouse fence knows is fenced for "orchestrator"
      Then only the span read names "specialists"
      And a braid grant carrying a read's own permission instead of spans:braided is refused when sealed

    @unit
    Scenario: A braid with no condition is fenced to the reader's held traces like any other
      Given sam's honoured proof carries a braid whose condition is every span
      When a span read is fenced for "orchestrator"
      Then the braid's clause sits under the held-trace semi-join with a predicate that is always true
      And its cache key differs from a braid with a condition and from a trace window

    @unit
    Scenario: Resealing a proof with other grants drops the honoured flag
      Given the trace module's plan check honoured sam's braids
      When the proof is sealed again, with its grants swapped or as it was
      Then its braids reach no fence until the plan check honours it again
      And narrowing it to "orchestrator" keeps the flag, since narrowing only removes grants

  Rule: Each span keeps its owner's privacy

    @integration
    Scenario: A braided span is redacted under its owning project's policy
      Given "specialists" hides span input and output from everyone
      And "orchestrator" shows span input and output to its members
      When sam opens a trace holding spans from both
      Then the "specialists" spans show no input or output
      And the "orchestrator" spans show theirs

    @unit
    Scenario: A braided span's redaction names the owner project
      Given "specialists" hides span input from sam
      When sam opens a braided "specialists" span in an "orchestrator" trace
      Then the redacted input says it is visible to members of "specialists"
      And never "members of this project", which would read as "orchestrator"

    @unit
    Scenario: A viewer with no role on the owner project is outside its role-keyed audiences
      Given "specialists" shows span input only to its own admins
      When sam, an admin of "orchestrator" with no role on "specialists", opens a braided span
      Then the span's input is hidden

    @integration
    Scenario: A braided span selected in the tree opens from its owner
      Given sam opened a trace from a link that carried no time, and the trace has since filled it in
      And the trace's spans have loaded, including a "specialists" span
      When sam selects that span in the tree
      Then the span is read from "specialists", under its privacy
      And it is read exactly as hovering over it before the click read it
      And a span selected before the trace's spans loaded is read from "specialists" once they have

    @unit
    Scenario: A braided span's cost shows only to a viewer who may see costs on its owner
      Given sam may see costs on "orchestrator" but not on "specialists"
      When sam opens the span tree of a trace holding spans from both
      Then the "orchestrator" spans show their cost
      And the "specialists" spans show none

    @unit
    Scenario: The header's cost adds braided spans only from owners that let the viewer see cost
      Given sam may see costs on "orchestrator" but not on "specialists"
      When sam opens the header of a trace holding spans from both
      Then the header's cost adds the "orchestrator" spans alone
      And a braided span whose owner's protections were not read adds no cost

  Rule: The trace view says where each span came from

    @integration
    Scenario: A braided span carries a badge naming its owning project
      When sam opens a trace holding braided spans
      Then each braided span carries a badge reading "Specialists"
      And the trace header says it includes spans from "specialists"

    @unit
    Scenario: A braided span whose parent was not braided is shown at the top of the trace
      Given a matching "specialists" span whose parent span does not match the condition
      When the trace's span tree is built for "orchestrator"
      Then the span is shown at the top of the trace, as a span with a missing parent is
      And nothing about the parent that was not braided is read to place it

    @unit
    Scenario: A braided span whose parent the reader can see hangs under it
      Given a matching "specialists" span whose parent is an "orchestrator" span
      When the trace's span tree is built for "orchestrator"
      Then the span hangs under that "orchestrator" span

    @unit
    Scenario: Nothing hints at owner spans that were not braided
      Given an "orchestrator" trace whose "specialists" spans partly match the condition
      When the trace is read for "orchestrator"
      Then no count, gap or placeholder stands for the spans that did not match

    @integration
    Scenario: Every view of the trace shows the same braided spans
      Given an "orchestrator" trace holding spans braided from "specialists"
      When sam opens its span list, full spans, timeline, resources or instrumentation badges
      Then each view shows the braided spans the span tree shows, each naming "specialists"
      And each braided span is protected by the policy of "specialists", the others by that of "orchestrator"

    @unit
    Scenario: A braided span from a signed call says who signed it
      Given a braided "specialists" span carrying a verified mark naming "orchestrator"
      When sam selects it
      Then the span says it was signed by "orchestrator"
      And a span with no mark, or with a mark naming another project, says nothing about signing

    @unit
    Scenario: An unsigned braided span does not claim a condition that needs a signature
      Given a second live braid from "specialists" into "orchestrator" whose condition also requires calls signed by "orchestrator"
      And a matching "specialists" span with no verified mark naming "orchestrator"
      When sam selects it
      Then the span gives only the first braid's condition as the reason it is shown

    @integration
    Scenario: Actions that would act on the owner's data are off on a braided span, with a reason
      When sam selects a braided span
      Then commenting, suggesting an edit and opening it in the playground are off, each saying why
      And a prompt it ran is listed as the owner's, with opening the prompt and the playground off
      And the span says it is shown because it matches the braid's condition, each matched condition on its own line as code

    @integration
    Scenario: Opening the owner project is offered only to someone who can open it
      When sam selects a braided span
      Then no link to open it in "specialists" is offered
      And a viewer who can read "specialists" is offered that link

    @integration
    Scenario: The trace header's totals include braided spans and say so
      Given an "orchestrator" trace holding braided spans with their own cost and tokens
      When sam opens the trace
      Then the header's duration, cost and tokens include the braided spans and say so
      And the trace's row in the list keeps the totals of "orchestrator" spans alone

  Rule: Outside the trace view, a project shows only its own spans in the first release

    @integration
    Scenario Outline: <surface> shows only the project's own spans
      Given an "orchestrator" trace holding braided spans
      When sam reads it through <surface>
      Then only "orchestrator" spans are read

      Examples:
        | surface                         |
        | the trace list and its totals   |
        | search and filters              |
        | analytics                       |
        | the REST trace API              |
        | the MCP server                  |
        | a trace export                  |
        | Langy                           |

    @unit
    Scenario: A public share link of a trace shows only the project's own spans
      Given an "orchestrator" trace holding braided spans
      When someone opens a public share link to it
      Then only "orchestrator" spans are read

  Rule: Evaluations are not shared in either direction

    @integration
    Scenario: The owner's evaluation results are not shown on braided spans
      Given a "specialists" monitor scored a span that is braided into an "orchestrator" trace
      When sam opens the trace
      Then no "specialists" evaluation result is shown
      And the span says evaluations from "specialists" stay in that project

    @unit
    Scenario: No reader monitor runs on a braided span
      Given an "orchestrator" monitor on every span
      When "specialists" records a span that is braided into an "orchestrator" trace
      Then the "orchestrator" monitor does not run on it

  Rule: A trace read carries the caller's proof all the way down

    @unit
    Scenario: A trace content read cannot swap the route's proof for an own-only one
      When a trace operation that reads span content mints its own proof instead of taking the caller's
      Then the trace route gate fails the build
      # Every content read takes the caller's proof, so the braids it carries reach
      # the read. Next to the route gate in specs/governance/aggregate-project.feature.

    @unit
    Scenario: A proof that cannot be narrowed to a project is refused, never read whole
      Given sam's proof holds "orchestrator" and a braid from "specialists"
      When a read narrows the proof to "specialists", or to a project the proof does not name
      Then the narrowing is refused as access not granted
      And no read falls back to the whole proof

    @unit
    Scenario: A trace no member holds narrows to the reader's own project, never the whole proof
      Given an aggregate's proof that reads two members
      When a per-trace read names no member and no member holds the trace
      Then the proof is narrowed to the aggregate's own project, holding no member's grant
      And a proof with no own project is answered as trace not found

    @integration
    Scenario: Paged and live span reads with braided spans are audited, or refused
      Given a live braid from "specialists" into "orchestrator"
      When sam pages through, or follows live, the spans of an "orchestrator" trace holding "specialists" spans
      Then each read records the braided spans viewed entry before it returns them
      And a read whose entry cannot be written fails and returns no "specialists" span

    @integration
    Scenario: A page's total counting an owner's spans is audited, even with none of them shown
      Given a live braid from "specialists" into "orchestrator"
      When sam asks for a page past the last span of an "orchestrator" trace holding "specialists" spans
      Then the page's total names "specialists" among the projects it counts
      And the read records the braided spans viewed entry naming "specialists" before it returns the total
      And a read whose entry cannot be written fails and returns no total

    @integration
    Scenario: A span tree page under a braid reads no span past its end
      Given a live braid from "specialists" into "orchestrator"
      When sam reads a full page of an "orchestrator" trace's span tree
      Then the page reads no span past its last one, so a "specialists" span after it is never read before its audit
      And the page offers a next page because it is full
      And when the trace ends on that page's last span, the next page holds no span

    @integration
    Scenario: Every view of a braided trace is audited, or refused
      Given a live braid from "specialists" into "orchestrator"
      When sam opens the header's braided totals, span tree, full spans, resources, timeline or instrumentation badges of an "orchestrator" trace holding "specialists" spans
      Then each read records one braided spans viewed entry before it returns them
      And a read whose entry cannot be written fails and returns no "specialists" span

    @unit
    Scenario: The instrumentation badges of a braided trace open the trace as the span tree does
      Given a live braid from "specialists" into "orchestrator"
      And sam's plan withholds the "orchestrator" trace he asks for
      When sam reads that trace's instrumentation badges
      Then the read is refused as withheld before any span is read
      And otherwise each badge row names the "specialists" span's owner, as the span tree does

    @unit
    Scenario: A span read that skips the audit door cannot be written
      Given the reads the trace module's span store and braid reads answer
      When any of them returns a "specialists" span, or totals or counts derived from one
      Then it returns only after the braided spans viewed entry is written, and fails when it cannot be
      And a read whose rows name their project rather than an owner is audited for every project not the reader's
      And a new span read cannot be called until it names how its result's owners are read

    @unit
    Scenario: A read made only to hide tool calls records no view
      Given a live braid from "specialists" into "orchestrator"
      And sam cannot see tool calls in "orchestrator"
      When sam opens the timeline of an "orchestrator" trace holding "specialists" spans
      Then a tool call's events are hidden from him
      And one braided spans viewed entry names the owners of the events he is shown
      And an owner whose spans were read only to tell which are tool calls is not named

    @unit
    Scenario: A span id two projects share counts as a tool call when either span is one
      Given an "orchestrator" span and a "specialists" span hold the same span id in one trace
      And sam cannot see tool calls in "specialists"
      When sam opens the trace's timeline
      Then the "specialists" events on that span id are hidden when either span is a tool call
      And they are hidden when the "specialists" span itself was not read
      And the timeline is refused when the spans cannot be read

    @integration
    Scenario: The reader's braid activity counts are audited, or refused
      Given a live braid from "specialists" into "orchestrator" with matching spans this week
      When sam opens the "orchestrator" Braids page and its activity counts the braid's spans
      Then the count records the braided spans viewed entry before it returns
      And a count whose entry cannot be written fails and returns no count

  Rule: The braid dialog previews what the reader will see

    @integration
    Scenario: The preview counts the reader's last 7 days of traces
      Given "orchestrator" recorded traces over the last 7 days, some holding matching "specialists" spans
      When an admin previews a condition for a braid from "specialists" into "orchestrator"
      Then the preview counts the traces that get every "specialists" span, some of them, or none
      And traces with nothing braided are still counted
      And a trace whose "orchestrator" and "specialists" spans are not parent and child counts as none
      And a trace holding "specialists" only through another braided owner counts as none, since the preview reads only the two projects

    @unit
    Scenario: Testing a trace marks nothing braided when no reader span is linked to an owner span
      Given an "orchestrator" trace whose "specialists" spans match the condition but none is parent or child of an "orchestrator" span
      When an admin tests the condition against that trace
      Then the "specialists" spans are returned, none marked braided

    @unit
    Scenario: Testing a trace and the preview hold a trace only through links the reader's fence holds
      Given an "orchestrator" trace whose root starts before the earliest window of every braid into "orchestrator"
      And a "specialists" span that is a child of that root
      When an admin tests the condition against that trace or previews it
      Then the "specialists" spans are returned, none marked braided
      And the preview reads links only from that earliest window, as the live fence does

    @integration
    Scenario: The preview counts calls that would stay hidden for want of a valid signature
      When an admin previews a condition requiring signed calls
      Then the preview counts the otherwise matching calls whose signature is missing or invalid

    @integration
    Scenario: Testing a trace renders it exactly as the reader will see it
      When an admin tests a condition against an "orchestrator" trace id
      Then that trace is returned with exactly the spans "orchestrator" would see under the condition through a direct link

    @unit
    Scenario: The preview asks for read access on both projects at the door
      Given an admin who can read "specialists" traces but not "orchestrator" traces
      When the admin previews a braid from "specialists" into "orchestrator"
      Then the preview is refused as a permission denial before it reads anything
      And the same holds the other way round

    @unit
    Scenario: The preview needs the Enterprise plan
      Given an organisation below Enterprise
      When an admin previews a braid
      Then the preview is refused with enterprise_plan_required naming the Braids feature

    @integration
    Scenario: The preview never reads a trace the reader does not have
      Given a "specialists" trace that "orchestrator" recorded nothing in
      When an admin previews or tests a condition that it matches
      Then that trace is neither counted nor returned

    @unit
    Scenario: The preview says when it counted only the newest traces
      Given "orchestrator" recorded more than 10,000 traces over the last 7 days
      When an admin previews a condition
      Then the preview counts the newest 10,000 and says it was capped

    @unit
    Scenario: The preview shows why a condition is refused
      When an admin previews a condition the compiler refuses
      Then the preview names the construct, where it is and how to write it
      And nothing is read

    @integration
    Scenario: The condition editor offers the owner's attribute keys
      When an admin writes a condition for a braid from "specialists"
      Then the editor offers the attribute keys of "specialists" spans over the last 7 days, most frequent first
      And LangWatch's reserved keys are never offered

    @integration
    Scenario: Each Braids page counts a braid's last 24 hours with its own project's proof
      Given a braid from "specialists" into "orchestrator"
      When the "specialists" Braids page shows the braid
      Then it counts the "specialists" spans that matched the braid in the last 24 hours
      When the "orchestrator" Braids page shows the braid
      Then it counts the braided spans "orchestrator" can see from "specialists" in the last 24 hours
      And neither page reads the other project's data

    @unit
    Scenario: A paused braid counts no braided spans on the reader's Braids page
      Given the organisation has left Enterprise
      When the "orchestrator" Braids page shows the braid from "specialists"
      Then it counts no "specialists" spans
