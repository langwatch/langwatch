Feature: Trace viewer protections honour group audiences
  The trace drawer hides captured content from the same members an LWQL chart
  does: a content audience naming a group opens only to that group's members.

@unit
Scenario: Trace content restricted to a group is visible to a member of that group
  Given trace input on a project is restricted to the "security" group
  When a member of the "security" group opens a trace on that project
  Then the trace input is visible to them

@unit
Scenario: Trace content restricted to a group is hidden from a member outside it
  Given trace input on a project is restricted to the "security" group
  When a member of no such group opens a trace on that project
  Then the trace input is hidden from them and the output stays visible

@unit
Scenario: A failed group membership read hides group-restricted trace content
  Given trace input on a project is restricted to the "security" group
  And the viewer's group membership cannot be read
  When they open a trace on that project
  Then the trace input is hidden from them

  @unit
  Scenario: A project-bound access token reads trace costs as its person
    Given a person's project-bound access token, which has no key row
    When it reads a trace over REST
    Then cost visibility is asked of that person's user principal at the project

  # A project-bound access token (`lw_at_`, minted by the hosted MCP's OAuth sign-in) is its
  # person capped at one project, so it reads content as that person does in the app. An API
  # key is not a person and keeps reading the public cut. Outside its own project the token is
  # capped: a by-id read that falls back to another project reads that project as the public.
  @unit
  Scenario: A project-bound access token reads restricted trace content as its person
    Given trace input, output, system instructions and tool calls are restricted to "Admins"
    When an admin's project-bound access token reads a trace over REST
    Then all four are visible to it, as they are to that admin in the app

  @unit
  Scenario: A project-bound access token reads another project's trace as the public
    Given a project-bound access token for one project
    When its by-id read finds the trace only in another project its person may read
    Then that trace's content is resolved as the public, not as the person

  @unit
  Scenario: A project-bound access token never reads more than its person
    Given trace input is restricted to "Admins"
    When a plain member's project-bound access token reads a trace over REST
    Then the trace input is hidden from it, as it is from that member in the app

  @unit
  Scenario: An API key keeps reading restricted trace content as the public
    Given trace input is restricted to "Admins"
    When an API key reads a trace over REST
    Then the trace input is hidden from it

  @unit
  Scenario: An API key the rule's audience names reads restricted trace content
    Given trace input, output, system instructions and tool calls are restricted to "Admins" and one named API key
    When that API key reads a trace over REST
    Then it sees all four, as Admins do
    And any other API key still sees none of them

  @unit
  Scenario: A project-bound access token's read folds in the policies its proof reads
    Given a project-bound access token reads through a proof that shares another project
    When its trace content protections are resolved
    Then the policy is read across the token's project and the shared one, strictest wins

  # Moved from project.getFieldRedactionStatus: the door moves with the protections' owner
  # (peer-cycles plan 2026-10-08 T2b, R36; namespace moves with its owner, CD-2).
  @unit
  Scenario: The field redaction status answers from the reader's own protections
    Given trace input on a project is hidden from a reader and visible to "Admins"
    When the reader asks traces for the project's field redaction status
    Then the input reads as redacted and visible to "Admins", and the output reads as visible

  @unit
  Scenario: Free text matches captured content only for a viewer who may read it
    Given trace input on a project is hidden from a reader
    When the reader searches the trace list with a bare word
    Then the word is matched against trace and span names only, not captured input or output
    And a reader under no content protection still matches captured input and output

  @unit
  Scenario: An attribute filter on a value the viewer may not read matches nothing
    Given trace input on a project is hidden from a reader
    When the reader filters the trace list on a captured-input attribute
    Then no trace matches on that attribute's value
    And a filter on an attribute the reader may read still matches as before

  # Access to a project can come from a role on the organization, on the team, or on the
  # project itself. All three count as "a member of the project" for content visibility,
  # because membership is the permission engine's own answer to reading traces there.
  # Moved from specs/data-privacy/content-visibility.feature (superseded PR #8298).

  @unit
  Scenario: An organization admin with no team role sees captured content
    Given no privacy rule restricts content on "web-app"
    And "olga" is an organization admin with no role on the "platform" team
    When "olga" opens a trace for "web-app"
    Then the trace input is visible to "olga"

  @unit
  Scenario: An organization admin with no team role is in the Admins audience
    Given a rule on "web-app" that restricts trace input to admins
    And "olga" is an organization admin with no role on the "platform" team
    When "olga" opens a trace for "web-app"
    Then the trace input is visible to "olga"

  @unit
  Scenario: A project-level role counts as project membership
    Given no privacy rule restricts content on "web-app"
    And "pete" holds a member role on "web-app" only
    When "pete" opens a trace for "web-app"
    Then the trace input is visible to "pete"

  @unit
  Scenario: Belonging to the organization does not put a viewer in the Members audience
    Given a rule on "web-app" that restricts trace input to the Members role group
    And "vera" holds a viewer role on the "platform" team and is an ordinary member of "acme"
    When "vera" opens a trace for "web-app"
    Then the trace input is redacted for "vera"

  @unit
  Scenario: Someone the permission engine denies trace access is not a member
    Given no privacy rule restricts content on "web-app"
    And "xena" is an ordinary member of "acme" with no role that reaches "web-app"
    When "xena" opens a trace for "web-app"
    Then the trace input is redacted for "xena"

  # When the input or output is hidden, the attributes that carry it are replaced whole.
  # Other span attributes are not blanked just because they contain a short word ("user",
  # "text") or an empty string that also appears somewhere in the hidden content.

  @unit
  Scenario: Hidden input is replaced whole in the attributes that carry it
    Given "dave" cannot see the input of a span
    When "dave" opens that span's attributes
    Then "langwatch.input" is replaced by a redaction placeholder naming the audience
    And the placeholder keeps its audience even when the hidden input shares a word with it

  @unit
  Scenario: Hidden output is replaced whole in the attributes that carry it
    Given "dave" can see the input of a span but not its output
    When "dave" opens that span's attributes
    Then the gen_ai output messages are replaced by a redaction placeholder naming the audience
    And the gen_ai input messages are still visible to "dave"

  @unit
  Scenario: Hiding input does not blank unrelated attributes
    Given "dave" cannot see the input of a span whose messages have the role "user" and an empty text part
    When "dave" opens that span's attributes
    Then an unrelated attribute whose value contains "user" is still visible to "dave"

  @unit
  Scenario: Hidden input copied into another attribute is still scrubbed
    Given "dave" cannot see the input of a span
    And an unrelated attribute carries a copy of that input's message text
    When "dave" opens that span's attributes
    Then that attribute is redacted for "dave"

  @unit
  Scenario: Media references of hidden content stay dropped when attribute rules apply
    Given "dave" cannot see the input of a trace that carries media references
    And a custom attribute rule hides another attribute from "dave"
    When "dave" opens the trace
    Then the reserved input media-reference attribute is still absent

  # An alert or a scheduled report quotes a trace to readers nobody identified:
  # modules/automation/specs/notifications-content-setting.feature. Input, output and custom
  # metadata can repeat each other, so a limit on one content category hides them all whole.
  # The caller names the marker that stands for hidden text.

  @unit
  Scenario: Trace text for an unknown reader hides what the project restricts
    Given trace input on a project is visible to "Admins" only
    When a trace's text is prepared for a message whose reader is unknown
    Then the input and the output read as the caller's marker
    And the trace's custom metadata reads as one entry holding that marker

  @unit
  Scenario: Trace text for an unknown reader hides the input when only the output is restricted
    Given trace output on a project is visible to "Admins" only
    When a trace's text is prepared for a message whose reader is unknown
    Then the input and the output read as the caller's marker

  @unit
  Scenario: Trace text for an unknown reader reads as the marker its caller chose
    Given a project that restricts an attribute and trace input
    When a caller asks for a trace's text with either marker
    Then every hidden value reads as that marker, with no audience named

  @unit
  Scenario: Trace text for an unknown reader is hidden whole when tool calls are restricted
    Given a project that restricts or drops only its tool calls
    And a trace whose output is a list of messages, one JSON text per line or one JSON array
    And a tool result in it has several lines, is shorter than 8 characters or is one long line
    When a trace's text is prepared for a message whose reader is unknown
    Then its input and output read as the caller's marker, in an alert and in a report's row

  @unit
  Scenario: Trace text for an unknown reader is hidden whole when system instructions are restricted
    Given a project that restricts or drops only its system instructions
    When a trace's text is prepared for a message whose reader is unknown
    Then its input and output read as the caller's marker, whether or not they hold an instruction

  # The caller names custom metadata, so a name can hold content as well as a value can.
  @unit
  Scenario: Trace text for an unknown reader hides custom metadata that may hold a restricted part
    Given a project that restricts its input, its output, its tool calls or its system instructions
    When a trace's text is prepared for a message whose reader is unknown
    Then all custom metadata reads as one entry holding the caller's marker, with no name and no count
    And the trace's user, thread, customer, labels, topic, model and SDK are unchanged
    And so are its name, time, status, cost and scores

  @unit
  Scenario: Trace text for an unknown reader shows a value of the hidden side nowhere
    Given a project that restricts only the input or only the output of its traces
    And a trace whose other side and custom metadata repeat a value of the restricted one
    When a trace's text is prepared for a message whose reader is unknown
    Then that value is nowhere in it, whatever form the restricted side was stored in

  @unit
  Scenario: Trace text for an unknown reader is unchanged without a restriction
    Given a project with no content restriction
    When a trace's text is prepared for a message whose reader is unknown
    Then its input, output, metadata and events are unchanged
    And an input or output that was never stored is still absent

  @unit
  Scenario: Trace text for an unknown reader is hidden when the privacy policy cannot be read
    Given a project whose privacy policy cannot be read
    When a trace's text is prepared for a message whose reader is unknown
    Then its input, output and metadata are redacted

  @unit
  Scenario: Trace text for an unknown reader drops the files of hidden content
    Given trace input on a project is visible to "Admins" only
    And a trace whose input and output carry files
    When a trace's text is prepared for a message whose reader is unknown
    Then the links to the input's and the output's files are gone

  @unit
  Scenario: Trace text for an unknown reader keeps empty text empty
    Given trace input on a project is visible to "Admins" only
    And a trace whose stored input is empty text
    When a trace's text is prepared for a message whose reader is unknown
    Then the input is still empty

  @unit
  Scenario: Trace text for an unknown reader hides event details that may hold a restricted part
    Given a project that restricts its trace input, its trace output, its tool calls or its system instructions
    When the text of a trace with a tracked event is prepared for a message whose reader is unknown
    Then every detail of the event reads as the caller's marker
    And its name and its metrics are unchanged

  @unit
  Scenario: Trace text for an unknown reader hides restricted event attributes
    Given a project that restricts a detail and a metric of its tracked events
    When a trace's text is prepared for a message whose reader is unknown
    Then that detail is redacted and that metric is left out
    And the event's other details and metrics are unchanged

  @unit
  Scenario: Trace text for an unknown reader hides the metadata a restricted attribute feeds
    Given a metadata field that is filled from an attribute with another name
    And a project that restricts that attribute by its stored name or a wildcard
    When a trace's text is prepared for a message whose reader is unknown
    Then that metadata field is redacted

  @unit
  Scenario: Trace text for an unknown reader hides the thread a restricted session names
    Given a trace whose thread was filled from the session its coding agent or framework sent
    And a project that restricts that session attribute by its stored name
    When a trace's text is prepared for a message whose reader is unknown
    Then the trace's thread is redacted and its other metadata is unchanged

  @unit
  Scenario: Trace text for an unknown reader hides the models a restricted attribute names
    Given a project that restricts the request or the response model attribute
    When a trace's text is prepared for a message whose reader is unknown
    Then the trace's models read as the caller's marker

  @unit
  Scenario: A fact about a trace for an unknown reader is hidden by its own attribute's rule alone
    Given a chart's group value, named by the attribute it comes from
    When it is prepared for a message whose reader is unknown
    Then it is redacted when the project restricts that attribute
    And it is unchanged when the project restricts only its tool calls

  @unit
  Scenario: Trace text for an unknown reader hides text whose source is not named
    Given a project that restricts any attribute or any one content category
    And a text whose source its caller cannot name
    When that text is prepared for a message whose reader is unknown
    Then it reads as the caller's marker
