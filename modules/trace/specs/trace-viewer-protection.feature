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
  # modules/automation/specs/notifications-content-setting.feature.

  @unit
  Scenario: Trace text for an unknown reader hides what the project restricts
    Given trace input on a project is visible to "Admins" only
    When a trace's text is prepared for a message whose reader is unknown
    Then the input reads "[REDACTED]" and the output is unchanged

  @unit
  Scenario: Trace text for an unknown reader hides restricted attributes and tool turns
    Given a custom attribute and the tool calls of a project are restricted
    When a trace's text is prepared for a message whose reader is unknown
    Then the metadata that came from that attribute is redacted
    And the tool turns are gone from the conversation

  @unit
  Scenario: Trace text for an unknown reader is unchanged without a restriction
    Given a project with no content restriction
    When a trace's text is prepared for a message whose reader is unknown
    Then its input, output and metadata are unchanged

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
    Then the links to the input's files are gone and the output's are kept

  @unit
  Scenario: Trace text for an unknown reader keeps empty text empty
    Given trace input on a project is visible to "Admins" only
    And a trace whose stored input is empty text
    When a trace's text is prepared for a message whose reader is unknown
    Then the input is still empty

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
    Then the trace's models read "[REDACTED]"

  @unit
  Scenario: Trace text for an unknown reader hides an event that quotes a step's hidden output
    Given trace output on a project is visible to "Admins" only
    And a trace with a tracked event whose detail quotes the output of one of its steps
    When a trace's text is prepared for a message whose reader is unknown
    Then that detail is redacted and the event's other details are unchanged

  @unit
  Scenario: Trace text for an unknown reader hides visible text that quotes hidden text
    Given a project that restricts only the input or only the output of its traces
    And a trace whose visible side quotes the hidden side of the trace or of one of its steps
    When a trace's text is prepared for a message whose reader is unknown
    Then the visible side reads "[REDACTED]", as it does in the opened trace

  @unit
  Scenario: Trace text for an unknown reader hides visible text that quotes a restricted turn
    Given a project that restricts only the tool calls or only the system instructions
    And a trace whose visible output quotes a tool result, a tool argument or a system instruction
    When a trace's text is prepared for a message whose reader is unknown
    Then that output reads "[REDACTED]"

  @unit
  Scenario: Trace text for an unknown reader hides visible text that quotes a tool step
    Given a project that restricts only the tool calls
    And a trace whose visible output quotes the arguments or the result of a tool step or tool block
    When a trace's text is prepared for a message whose reader is unknown
    Then that output reads "[REDACTED]"
    And the tool step's own input and output read "[REDACTED]"

  @unit
  Scenario: Trace text for an unknown reader hides what a tool call sent and returned
    Given a project that restricts only the tool calls
    And a trace whose visible input or output holds a tool call or a tool result in a message
    When a trace's text is prepared for a message whose reader is unknown
    Then the arguments and the result read "[REDACTED]", numbers and field names included
    And the tool's name, the call's id and the rest of the conversation are unchanged

  @unit
  Scenario: Trace text for an unknown reader hides developer instructions as system instructions
    Given a project that restricts only the system instructions
    And a trace whose input holds a "developer" turn that its visible output quotes
    When a trace's text is prepared for a message whose reader is unknown
    Then the turn is gone from the conversation and the output reads "[REDACTED]"

  @unit
  Scenario: Trace text for an unknown reader is prepared however deep it nests
    Given a project that restricts a part of its traces
    And a trace whose captured text nests thousands of levels deep
    When a trace's text is prepared for a message whose reader is unknown
    Then a deep text that quotes hidden text reads "[REDACTED]"
    And a deep text that quotes nothing is unchanged

  @unit
  Scenario: Trace text for an unknown reader hides quotes of numbers, trimmed text and field names
    Given a hidden value that is a long number in a list or ends in a new line
    And visible text that quotes it, also as the name of a field
    When a trace's text is prepared for a message whose reader is unknown
    Then the quote reads "[REDACTED]"

  @unit
  Scenario: Trace text for an unknown reader hides visible text that quotes a restricted attribute
    Given a project that restricts a custom attribute
    And a trace whose visible output quotes that attribute's value
    When a trace's text is prepared for a message whose reader is unknown
    Then that output reads "[REDACTED]"

  @unit
  Scenario: Trace text for an unknown reader keeps text that shares a short word with a hidden value
    Given a restricted attribute or tool result as short as "ok", "1" or "user"
    And visible text that uses the same word in a sentence
    When a trace's text is prepared for a message whose reader is unknown
    Then that text is unchanged
    And a visible value equal to a short hidden word reads "[REDACTED]"

  @unit
  Scenario: Trace text for an unknown reader keeps a visible input under a wide attribute rule
    Given a project whose attribute rule also matches the attribute its visible input is stored in
    When a trace's text is prepared for a message whose reader is unknown
    Then the input is unchanged

  @unit
  Scenario: Trace text for an unknown reader hides metadata that quotes hidden text
    Given trace output on a project is visible to "Admins" only
    And a trace with a metadata value and a metadata key that quote the hidden output
    When a trace's text is prepared for a message whose reader is unknown
    Then that value and that key read "[REDACTED]"
    And the trace's other metadata is unchanged

  @unit
  Scenario: Trace text for an unknown reader hides an event name that quotes hidden text
    Given trace output on a project is visible to "Admins" only
    And a trace with a tracked event whose name and field names quote the hidden output
    When a trace's text is prepared for a message whose reader is unknown
    Then those names read "[REDACTED]" and an event that quotes nothing keeps its own

  @unit
  Scenario: Trace text for an unknown reader hides text whose source is not named
    Given a project that restricts any attribute or any one content category
    And a text whose source its caller cannot name
    When that text is prepared for a message whose reader is unknown
    Then it reads "[REDACTED]"
