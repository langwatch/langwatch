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

  # The tools category covers a tool call's arguments and result, and the tool definitions sent
  # with a model request, wherever the trace read shows them: the tool-call span's own input and
  # output, tool turns inside conversations, and the trace input and output of a tool-rooted trace.

  @unit
  Scenario: Hidden tool calls are redacted on the tool-call span
    Given "dave" can see input and output but not tool calls, which are restricted to "Admins"
    When "dave" opens a trace with a tool-call span
    Then the tool-call span's input and output read "[REDACTED] (visible to Admins)"
    And the tool-call span's argument and result attributes read the same placeholder
    And its name, timings, status and model are still visible to "dave"

  @unit
  Scenario: A tool result quoted in a later model call is hidden
    Given "dave" cannot see tool calls
    And a later model call's conversation quotes a tool call's result as a tool turn
    When "dave" opens the trace
    Then that tool turn reads the placeholder for "dave"
    And other messages that share a word with the tool call stay visible

  @unit
  Scenario: Hidden tool calls inside model messages are redacted
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a trace whose model call carries tool calls and tool results
    Then each tool-call argument and tool result reads "[REDACTED] (visible to Admins)"
    And the rest of each message is still visible to "dave"
    And the attribute carrying that conversation hides the same tool turns

  @unit
  Scenario: Visible tool calls are left as captured
    Given "dave" can see input, output and tool calls
    When "dave" opens a trace with a tool-call span
    Then the tool-call span's input and output are still visible to "dave"

  @unit
  Scenario: Input or output stays hidden on its own while tool calls are visible
    Given "dave" can see tool calls but not one side, input or output, of a span
    When "dave" opens a trace with a tool-call span
    Then the tool-call span's hidden side is redacted and the other is still visible to "dave"

  @unit
  Scenario: A tool turn of an unrecognised shape is hidden except its name and id
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a trace whose model call carries tool turns in any provider's shape
    Then every field of each tool turn other than its type, name and id reads "[REDACTED] (visible to Admins)"

  @unit
  Scenario: A tool result's own name and id are hidden with the rest of it
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a tool turn whose arguments or result are a record with its own "name" and "id"
    Then the whole record reads "[REDACTED] (visible to Admins)"
    And the tool's name and call id on the turn itself are still visible to "dave"
    And a record with a name and an id outside a tool turn is left as captured

  @unit
  Scenario: A structured-chat action's input is hidden unless it is the final answer
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a message holding an "action" with an "action_input", as an object or as JSON text
    Then the action's input reads "[REDACTED] (visible to Admins)"
    And the action, which names the tool, is still visible to "dave" unless the text was printed or cut short
    And the input of the action "Final Answer" is still visible to "dave"
    And an "action" without an "action_input" is left as captured

  @unit
  Scenario: Agent frameworks' tool turns are hidden
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads AutoGen, Semantic Kernel, Gemini code execution or LangChain agent steps in a conversation
    Then each call's arguments and each result read "[REDACTED] (visible to Admins)", however the type is capitalised
    And each tool's name and call id are still visible to "dave"
    And a record that carries a "call_id" with nothing else of a tool's, as a phone call's does, is still visible

  # The list is what is supported: a tool call in another framework's own shape is not claimed.
  @unit
  Scenario Outline: A supported framework's tool calls are hidden
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a span that recorded a tool call as <framework> does
    Then the tool's arguments, results and definitions read "[REDACTED] (visible to Admins)"
    And the tool's name is still visible to "dave"
    And a viewer who can see tool calls reads the span as captured

    Examples:
      | framework                             |
      | a DSPy ReAct trajectory               |
      | a DSPy ReAct prompt's sections        |
      | Pydantic AI's request parameters      |
      | a LlamaIndex tool selection           |
      | a LangChain agent action              |
      | the calls smolagents prints           |
      | the Claude Agent SDK's content blocks |
      | the Claude Agent SDK's printed blocks |
      | Vercel AI's tool-call attributes      |

  @unit
  Scenario: A tool call an agent writes as text is hidden
    Given "dave" cannot see tool calls
    When "dave" reads a message holding a tool call or result as XML, or as "Action" and "Action Input" lines
    Then the call's input and its result read the placeholder
    And the text around them is still visible to "dave"
    And prose that only names a tag or uses the word "Action" is left as written
    And everything after a step's input or result reads the placeholder until the next step label
    And an answer after a "Final Answer" label is still visible to "dave"

  @unit
  Scenario: Tool definitions keep only each definition's name
    Given "dave" cannot see tool calls
    When "dave" opens a model call whose request lists the tools it may call
    Then each tool definition's description and schema read the placeholder
    And each definition's name and the request's messages stay visible
    And the same holds for OpenTelemetry's "gen_ai.tool.definitions" attribute, flat or unflattened
    And a viewer who can see tool calls reads every definition as captured

  # Failing closed: a line that prints a tool turn is hidden even when a user pasted it as code.
  # Quotes in prose and reprs are inconsistent, so only a quote-free pair on one line counts as closed.
  @unit
  Scenario: A tool turn printed inside text is hidden from the line where it opens
    Given "dave" cannot see tool calls
    When "dave" opens a message whose text prints a tool turn, as JSON, a repr, a protobuf dump or a Node printed object
    Then the text reads the placeholder from the line where the printed turn opens
    And the lines before it stay visible
    And a line before it whose brackets hold a quote, such as (see "x"), is hidden too
    And any earlier bracketed line is hidden too when the printed turn has no bracket open around it

  @unit
  Scenario: A failed tool call's error text is hidden on the span and on the trace
    Given "dave" cannot see tool calls
    When "dave" opens a trace whose tool call failed
    Then the tool span's error message, stacktrace and exception attributes read the placeholder
    And the trace's error text reads the placeholder unless the trace has no tool call
    And the error-message facet lists no values for "dave"
    And that the span and the trace failed is still shown

  # A caller repeats the error of the tool that failed under it. Without the trace's spans the
  # read cannot rule a tool call out, so the text fails closed.
  @unit
  Scenario: A tool's error repeated by the spans above it is hidden
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a span that repeats the error of a tool that failed under it
    Then its error message, stacktrace, exception and status attributes and exception events read "[REDACTED] (visible to Admins)"
    And an "error" attribute that is only a flag or a number is still visible to "dave"
    And the same holds when the read cannot tell whether the trace has a tool call
    And that the span failed is still shown
    And in a trace with no tool call the error text is still visible to "dave"
    And a viewer who can see tool calls reads the error as captured

  @unit
  Scenario: A corrected error that may repeat a tool's is withheld
    Given "dave" cannot see tool calls
    When "dave" reads a correction to the error of a span in a trace with a tool call
    Then the corrected error is withheld
    And in a trace with no tool call the corrected error is still visible to "dave"

  # The address in a media reference can be fetched on its own. A message's role does not prove
  # where its image came from: some providers send a tool's result back in a user message.
  @unit
  Scenario: Media returned by a tool is not referenced
    Given "dave" cannot see tool calls
    When "dave" reads a trace whose media references include an image a tool returned
    Then that reference is left out, whatever role it was recorded under
    And a reference whose address is still in the content shown to "dave" is kept
    And a read without the trace's spans leaves out every reference it cannot place in that content
    And a viewer who can see tool calls reads every reference

  @unit
  Scenario: Media references of hidden content are left out of a trace's metadata
    Given "dave" cannot see captured input
    When "dave" reads over REST a trace that carries input and output media references
    Then its metadata holds no input media reference and still holds the output ones

  @unit
  Scenario: Hidden tool calls on coding-agent log records are redacted
    Given "dave" can see input, output and system instructions but not tool calls, which are restricted to "Admins"
    When "dave" opens a coding-agent trace whose log records carry tool runs and a prompt
    Then each tool run's arguments and result are withheld, naming "Admins" as the audience
    And the tool's name is still visible to "dave"
    And the user's prompt is still visible to "dave"

  @unit
  Scenario: Hidden tool calls are redacted on every V2 read
    Given "dave" can see input and output but not tool calls, which are restricted to "Admins"
    When "dave" reads a span whose conversation and attributes carry tool calls and tool results
    Then each tool-call argument and tool result reads "[REDACTED] (visible to Admins)"
    And the message text, tool names and ids are still visible to "dave"

  @unit
  Scenario: Hidden tool calls in span events are redacted
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a span whose events carry tool messages and tool calls
    Then each tool message's content and each tool call's arguments read "[REDACTED] (visible to Admins)"

  # The keys left on a tool span are a fixed list, since a tool's own keys are open-ended.
  @unit
  Scenario: A tool span keeps only the attributes that carry no content
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a tool span carrying its command, its file path and custom keys of its own
    Then each of those values reads "[REDACTED] (visible to Admins)"
    And the tool's name, call id, duration, outcome, token counts and service are still visible to "dave"
    And the same holds for a coding agent's execution phase, which repeats the tool's command
    And another span's custom attributes are still visible to "dave"
    And a viewer who can see tool calls reads every attribute as captured

  @unit
  Scenario: Every event of a tool span hides its content
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads the events of a tool span, or of the execution phase under it
    Then each event's content reads "[REDACTED] (visible to Admins)" whatever the event is called
    And an event named as a tool's, such as "tool.output", hides its content on a span of any type
    And another span's ordinary events are still visible to "dave"
    And a viewer who can see tool calls reads every event as captured

  # The span rows a read tells tool spans by stop at a limit on a very large trace.
  @unit
  Scenario: An event whose span was not read counts as a tool call's
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads the events of a trace with more spans than one read returns
    Then an event on a span that was not read has its content hidden
    And an ordinary event on a span that was read is still visible to "dave"

  @unit
  Scenario: The span summary and the span detail agree on which spans are tool calls
    Given a span is tied to a tool call only by one of its attributes
    When "dave", who cannot see tool calls, reads the trace's events
    Then that span's events are hidden, whichever of those attributes it carries

  @unit
  Scenario: Tool content in a trace's metadata is hidden over REST
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads over REST a trace whose metadata holds a tool's arguments or error text
    Then those values read "[REDACTED] (visible to Admins)", as they do in the drawer
    And an attribute hidden from "dave" by a custom rule is hidden in the metadata too
    And the rest of the metadata is still visible to "dave"

  # An exception event fails closed on any span: it may repeat a tool call's error, which can
  # quote the call's arguments or result.
  @unit
  Scenario: Hidden tool calls in trace-level span events are redacted
    Given "dave" can see input and output but not tool calls, which are restricted to "Admins"
    When "dave" opens the trace's event timeline in the drawer or on its share page
    Then each exception event's message and stacktrace read "[REDACTED] (visible to Admins)"
    And each tool message's content and each tool call's arguments read the same placeholder
    And the other content of each event and its name, span and time are still visible to "dave"
    And a viewer who can see tool calls reads every event as captured

  @unit
  Scenario: A trace whose root is a tool call hides its input and output
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a trace whose root span is a tool call
    Then the trace input and output are hidden and visible to "Admins"

  @unit
  Scenario: A corrected tool call is withheld like a captured one
    Given "dave" cannot see tool calls
    When "dave" reads a correction to a tool span and to a model call's conversation
    Then the tool span's corrected content is withheld and the conversation's tool turns are hidden
    And when the read cannot tell which spans are tool calls, every corrected span content is withheld

  @unit
  Scenario: A corrected span tied to a tool call by any of its attributes is withheld
    Given "dave" cannot see tool calls
    When "dave" reads a correction whose attributes give a span a tool call's id, nested or dotted
    Then the span's corrected content is withheld, as it is on a captured span with that attribute
    And a viewer who can see tool calls reads the correction as saved

  @unit
  Scenario: Tool content in corrected trace metadata is hidden like captured metadata
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a correction to a trace's metadata holding a tool's arguments, result or error text
    Then those values read "[REDACTED] (visible to Admins)", as they do in captured metadata
    And the rest of the corrected metadata is still visible to "dave"
    And a viewer who can see tool calls reads the correction as saved

  @unit
  Scenario: Content joined from coding-agent logs passes the same protections
    Given "dave" cannot see captured input or tool calls
    When "dave" reads a coding-agent trace whose span content is joined from its log records
    Then the joined content is redacted exactly as captured content would be

  @unit
  Scenario: A trace search without spans hides a tool-rooted trace's input and output
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" searches traces without asking for spans and a result's root span is a tool call
    Then that result's input and output read "[REDACTED] (visible to Admins)"

  @unit
  Scenario: A session whose latest trace is rooted at a tool call hides its previews
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads the Sessions lens and a session's latest trace has a tool call at its root
    Then that session row's input and output previews are hidden and visible to "Admins"
    And a session whose latest trace is rooted elsewhere keeps its previews
    And a viewer who can see tool calls reads the previews as captured

  @unit
  Scenario: Tool input and result keys are hidden on a span of any type
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a span not typed as a tool call whose content carries "tool_input", "tool_output", "tool_parameters" or "function_args" keys
    Then each of those values reads "[REDACTED] (visible to Admins)"
    And the span's other content is still visible to "dave"
    And a viewer who can see tool calls reads those values as captured

  @unit
  Scenario: Facet values of tool-call content are withheld
    Given "dave" cannot see tool calls
    When "dave" asks for the values of a tool-call attribute or a captured input or output attribute
    Then the values are withheld
    And the values of other attributes are still offered

  # A facet does not know the span or event a value came from, so the keys known to hold a tool's
  # content are withheld on every span, and any other custom key is still offered.
  @unit
  Scenario: Facet values under a key that may hold tool content are withheld
    Given "dave" cannot see tool calls
    When "dave" asks for the values of "tool_input", "tool.parameters", "full_command" or an event's "content"
    Then the values are withheld, as they are on the span itself
    And the values of a tool's name, a model, a token count and a custom attribute are still offered
    And a viewer who can see tool calls is offered all of them

  @unit
  Scenario: A filter on an attribute holding tool content matches nothing
    Given "dave" cannot see tool calls
    When "dave" filters traces on a "tool_input" or "full_command" attribute
    Then the filter matches nothing
    And a filter on an ordinary custom attribute still applies

  @unit
  Scenario: The addresses of a tool's images are withheld from facets and filters
    Given "dave" cannot see tool calls
    When "dave" lists the values of a trace's input or output media references, or filters on them
    Then the values are withheld and the filter matches nothing
    And a viewer who can see tool calls may list them and filter on them

  @unit
  Scenario: A user's own words are not hidden because a tool was asked the same thing
    Given "dave" cannot see tool calls
    When "dave" opens a trace whose search tool was called with the question the user typed
    Then the user's input and the trace output are still visible to "dave"

  @unit
  Scenario: An evaluation's inputs and details are withheld from a viewer who cannot see tool calls
    Given "dave" may read input and output but cannot see tool calls
    When "dave" opens the evaluations recorded against a trace
    Then each evaluation's inputs, details and error text are withheld, since they can quote a tool call
    And its score, verdict and label are still shown

  @unit
  Scenario: Every trace read withholds evaluation content from a viewer who cannot see tool calls
    Given "dave" may read input and output but cannot see tool calls
    When "dave" reads a trace's evaluations over REST, in a search, an export, a share or the drawer
    Then each evaluation's inputs, details, error text and last attempt error are withheld
    And its score, verdict and label are still shown
    And a viewer who can see tool calls still reads all of them

  @unit
  Scenario: Evaluation span events withhold their content from a viewer who cannot see tool calls
    Given "dave" may read input and output but cannot see tool calls
    When "dave" opens the trace's event timeline in the drawer or on its share page, or a span's detail
    Then each evaluation event's inputs, details, explanation and error text are withheld
    And its name, score, verdict and label, and the event's span and time, are still shown
    And a viewer who can see tool calls reads every evaluation event in full

  @unit
  Scenario: The prompt-studio span read hides tool calls from a viewer who cannot see them
    Given "dave" may read input and output but not tool calls, which are restricted to "Admins"
    When "dave" opens a model call in the prompt studio, from a link naming its trace or its span
    Then each tool-call argument and tool result reads "[REDACTED] (visible to Admins)"
    And the span's error text reads the same placeholder
    And a viewer who can see tool calls reads the conversation as captured

  @unit
  Scenario: Tool turns inside prompt variables are hidden in the prompt studio
    Given "dave" may read input and output but not tool calls, which are restricted to "Admins"
    When "dave" opens a model call whose prompt variables hold tool turns, its own or from the span that compiled the prompt
    Then each tool result in them reads "[REDACTED] (visible to Admins)", also inside a JSON string
    And the variables of a prompt compiled in a tool call are withheld
    And the other variables are still visible to "dave"
    And a viewer who can see tool calls reads every variable as captured

  @unit
  Scenario: A tool message marked by its type or call id is hidden in the prompt studio
    Given "dave" may read input and output but not tool calls, which are restricted to "Admins"
    When "dave" opens a model call with a message that only its type or its tool call id ties to a tool
    Then that message's content reads "[REDACTED] (visible to Admins)"
    And the conversation keeps the messages and roles it has for a viewer who can see tool calls

  @unit
  Scenario: The prompt-studio span read withholds the conversation from a viewer who cannot read it
    Given "dave" cannot read captured input
    When "dave" opens a model call in the prompt studio
    Then its messages, system prompt, prompt variables and error text are withheld
    And its model and settings are still shown
