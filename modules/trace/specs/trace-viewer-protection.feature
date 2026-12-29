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
Scenario: A custom attribute restricted to a group is visible to a member of that group
  Given a rule restricts a custom attribute on a project to the "security" group
  When a member of the "security" group opens a trace on that project
  Then the attribute's value is shown to them
  And an attribute restricted to "Admins" is still hidden from them

@unit
Scenario: A custom attribute restricted to a group is hidden from a member outside it
  Given a rule restricts a custom attribute on a project to the "security" group
  When a member of no such group opens a trace on that project
  Then the attribute is hidden from them, and the drawer names who may see it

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
  # with a model request, wherever a trace read could show them. No list of shapes is complete, so
  # a viewer outside the audience reads only what is known to be safe: text when we know who said
  # it, or when its field is named as speech and nothing in the whole captured value carries a tool
  # mark; the plain text of a declared text value or of a retrieved passage; and the values of a
  # fixed list of attribute keys. Anything else reads the audience placeholder.

  @unit
  Scenario: Content of an unknown shape is hidden
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads content holding a role, field, tag, JSON or bracketed label line that is not known to be safe
    Then it reads "[REDACTED] (visible to Admins)", in a text from the line where it starts
    And the plain text before that line is still visible to "dave"
    And a record nothing in which is known to be safe is hidden with its keys
    And a viewer who can see tool calls reads it as captured

  # The cost of the rule above: a custom field with a name on no list is hidden too.
  @unit
  Scenario: Plain chat text and retrieved text stay visible
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a model call with chat messages, retrieved passages and a custom input
    Then a message, an assistant's JSON answer and a passage of plain text are still visible to "dave"
    And so is the question in the custom input
    And a structured passage and the custom input's other fields read "[REDACTED] (visible to Admins)"
    And a viewer who can see tool calls reads all of them as captured

  # What supported frameworks record of an ordinary step, as each sent it. A few stay hidden and
  # are named with the reason: printed Python objects and prompts, an answer passed as a tool
  # call's argument, names on no list, and text beside a tool's data in the same value.
  @unit
  Scenario: A supported framework's questions and answers stay visible
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens an ordinary step of a supported framework, over REST or in the drawer
    Then every question and answer a viewer who can see tool calls reads there is visible to "dave", but for the named exceptions
    And OTLP's key-value lists, OpenInference's numbered parts and lists of typed values are read as the messages they hold

  # The names are a closed list, matched exactly: "sql_question" is not "question".
  @unit
  Scenario: A field named as speech is shown in a value with no tool mark
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a step's input or output with text in a field named "question", "prompt", "system", "instructions", "user_msg" or "answer"
    And nothing in that input or output marks a tool's data
    Then that text is visible to "dave", up to the first line that is more than text
    And a field with any other name reads "[REDACTED] (visible to Admins)"
    And tools offered to a model, empty lists of calls and counts are no tool mark

  # A mark is a call or a result by role, type or shape, an input beside an output, a key or a
  # name with a tool's word in it, or a printed tool turn, at any depth and in JSON text.
  @unit
  Scenario: One tool mark hides every named field of a value
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a step's input or output that holds a tool mark anywhere
    Then every field of it named as speech reads "[REDACTED] (visible to Admins)", as an object and as JSON text
    And a message whose speaker is known is still visible to "dave"

  # A tool's argument is called "query" and its result "output" as often as a question and an
  # answer are. A role our own intake wrote around a value is no evidence, and it leaves no trace,
  # so a message that could be such a wrapper counts as one and fails closed.
  @unit
  Scenario: A name a tool's data has too is shown only where someone is known to speak
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads text in a field named "response", "output", "outputs", "input", "inputs", "query" or "query_str"
    Then it is visible to "dave" on a model's step, or inside a message whose speaker the customer sent
    And it reads "[REDACTED] (visible to Admins)" on any other step, an agent's too, beside such a message, and inside a message only our intake wrote
    And messages and questions in a record of that name are still visible to "dave"

  @unit
  Scenario: LangChain's messages are shown by who spoke them
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads messages that name a human, an AI or the system by LangChain's type or class
    Then their text is visible to "dave"
    And a message of any other type or class is hidden, whatever its arguments claim

  # A user's message can send a tool's result back, so its JSON is read by its names alone.
  @unit
  Scenario: An assistant's JSON answer is shown whole on a model's step alone
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a message whose text is JSON with no tool mark and no role in it
    Then every text in an assistant's is visible to "dave" on a model's step
    And in a user's, or on any other step, only the fields named as speech are

  @unit
  Scenario: A value beyond the reading limits shows no named field
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a value nested more than 64 levels deep, or holding more than 20,000 values
    Then every field of it named as speech reads "[REDACTED] (visible to Admins)"
    And the work of looking for tool marks grows no faster than the value

  # The known limit. A step is a tool's when it says so; data that says nothing reads as an answer.
  @unit
  Scenario: Tool data that nothing marks is not recognised
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a step that does not say it is a tool's and whose data carries no tool mark
    Then plain text and a user's message under "output" are visible to "dave"
    And so are a query, an output, a response and an assistant's JSON on a model's step alone

  # The exception to that limit, by the library's own name: OpenInference's smolagents puts a tool's
  # result, as plain text, on a chain step named "Step 1".
  @unit
  Scenario: A generic step of a library that leaves tool results unmarked is hidden
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a smolagents step that has no type, or is only a chain
    Then its input and output read "[REDACTED] (visible to Admins)"
    And a model's or an agent's step of smolagents, and the same step of any other library, read as before
    And a viewer who can see tool calls reads all of them as captured

  # A role and a content prove nothing on their own: a tool can be given, or return, a record of
  # that shape. So a message counts only where a supported format keeps its messages: the value
  # itself or a list of them, "messages", "choices[].message", a list of wrapped messages,
  # Gemini's "contents" and "candidates[].content", and a closed list of names frameworks give what
  # stands around a conversation, such as "output", "update" and "generations".
  @unit
  Scenario: Tool data shaped like a chat message is hidden
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a step not typed as a tool whose tool input, result or custom attribute holds a role and a content
    Then that record reads "[REDACTED] (visible to Admins)", as an object and as JSON text
    And so it does on the opened trace, its share page, the prompt studio and in a saved correction
    And the trace's own input or output with the same text reads the placeholder too

  @unit
  Scenario: Messages of a supported format stay visible
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a trace whose step recorded plain text, or a conversation as OpenAI, Anthropic, Gemini, Vercel AI, LangChain, OpenInference or Claude Code do
    Then the question and the answer are visible to "dave" on the step and on the opened trace

  @unit
  Scenario: A developer message stays visible like a system message
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a conversation with a message of OpenAI's "developer" role
    Then its text and its role are visible to "dave", as a system message's are
    And a tool call printed in it still reads the placeholder

  @unit
  Scenario: A developer message is hidden with the system instructions
    Given a conversation with a message of OpenAI's "developer" role
    When a viewer who cannot see system instructions reads it
    Then the developer message is left out, in the input and in the attributes that carry it
    And a viewer who can see system instructions reads it as captured

  @unit
  Scenario: Passages a tool retrieved are hidden
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a tool call that retrieved passages of plain text
    Then each passage's text and ids read "[REDACTED] (visible to Admins)"
    And a viewer who can see tool calls reads them as captured

  @unit
  Scenario: A trace's input and output are hidden on every list, header and share
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a trace's row in a list, or its header or share page where no step shows the text
    Then the trace's input, output and error text read "[REDACTED] (visible to Admins)"
    And the input and output are flagged as redacted, whatever the type of its root span
    And that the trace failed is still shown
    And a trace that recorded no input shows none
    And a viewer who can see tool calls reads them as captured

  @unit
  Scenario: A trace's own text is shown only where one of its spans still shows it
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a trace over REST together with its spans
    Then the trace's input or output is visible to "dave" where a span he reads still shows the same text
    And otherwise it reads "[REDACTED] (visible to Admins)", as it does when the spans were not read

  @unit
  Scenario: An opened trace shows its input and output where one of its steps still shows the same text
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a trace in the drawer or on its share page
    Then its input is shown where one of the trace's own steps, as "dave" reads it, shows the same text
    And its output is judged the same way on its own
    And media sent with a shown message stays hidden
    And the trace's row in a list or a session still reads "[REDACTED] (visible to Admins)"

  @unit
  Scenario: An opened trace's text that none of its steps shows stays hidden
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a trace whose output only a tool call, or only another project's step, holds
    Then the output reads "[REDACTED] (visible to Admins)" and is flagged as redacted
    And so does an output that is JSON or a bare number
    And so do its input and output when its steps cannot be read, or may not all have been read

  @unit
  Scenario: An opened trace keeps a hidden input or output category hidden
    Given "dave" can see neither tool calls nor captured input
    When "dave" opens a trace whose steps show its output
    Then the input stays hidden and the output is shown

  @unit
  Scenario: A linked span's tool data is hidden under its own project's rule
    Given a trace holding a step of the reader's project and a linked step of another project
    And only one of the two projects restricts tool calls from "dave"
    When "dave" reads the trace's spans
    Then the tool turns and results of that project's step are hidden and the other's are as captured

  @unit
  Scenario: An export hides tool calls from a viewer who cannot see them
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" exports traces as CSV or JSON, with their spans or without
    Then the file holds the user's question and no tool call's input or result
    And a viewer who can see tool calls exports them as captured

  @unit
  Scenario: Opening a trace reads no spans for a viewer who can see tool calls
    Given a viewer who can see tool calls, or a project with no rule on them
    When the viewer opens a trace in the drawer
    Then its input and output read as captured
    And no span is read to check them

  @unit
  Scenario: Hidden tool calls are redacted on the tool-call span
    Given "dave" can see input and output but not tool calls, which are restricted to "Admins"
    When "dave" opens a trace with a tool-call span
    Then the tool-call span's input and output read "[REDACTED] (visible to Admins)"
    And the tool-call span's argument and result attributes read the same placeholder
    And its name, timings, status and model are still visible to "dave"

  @unit
  Scenario: A step that names its tool is a tool call whatever its type
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a step not typed as a tool whose attributes describe the one tool it ran or its call, or give it a tool's type, such as MCP's "tools/call"
    And it does not matter which tool, or which vendor's prefix the attribute has
    And a function's arguments, input, output, result or call id describe a call too, such as "function.arguments" or "function_args"
    Then the step's input and output read "[REDACTED] (visible to Admins)", plain text too
    And so does the trace's own input or output with the same text, on every read, export and in the prompt studio

  # The step itself has to say it is a tool or a tool's result.
  @unit
  Scenario: A step that only mentions a tool still shows its text
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a step that lists the tools offered to a model, its choice of one, how many it called, messages that hold calls, or a tool's word in its answer format, schema or prompt variables
    Then its question and answer are still visible to "dave"
    And so are those of a step with the word "tool" in its own name, or in a key that describes no tool
    And so are those of a step that only names a function, such as "aws.lambda.function_name", or a tool in its custom metadata

  @unit
  Scenario: A step's tool mark is not lost on the way to a reader
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    And a step whose attribute naming its tool is replaced by another when they are nested, or cut to the plan's preview
    When "dave" reads the step
    Then its input and output read "[REDACTED] (visible to Admins)"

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
  Scenario: A recognised tool turn keeps only its type, name and id
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a trace whose model call carries tool turns in any provider's shape
    Then every field of each recognised tool turn other than its type, name and id reads "[REDACTED] (visible to Admins)"
    And a tool turn that is not recognised is hidden whole, a field that only sounds like a call's too

  # OpenAI's Responses API and Anthropic name each tool of their own by an item's type alone.
  @unit
  Scenario: A provider's built-in tool item is hidden
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a model's output that holds a built-in tool's item, such as a "code_interpreter_call", as a list of items or as an assistant's JSON
    Then the item's code, arguments and results read "[REDACTED] (visible to Admins)"
    And a message beside it in a list of items is still visible to "dave"
    And an answer that only sounds like one, such as a "phone_call", is left as written

  @unit
  Scenario: A tool turn counts only where a tool turn belongs
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a record that holds a tool call's id or a tool's name, as "tool", "function_name" or "call_id" too
    Then it is a tool turn if it is a message, a part of one, or has a known tool type or role
    And anywhere else it is hidden whole, its id and name too

  @unit
  Scenario: A message of an unknown type is hidden
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a message, or a record wrapping messages, whose "type" no supported format uses
    Then it reads "[REDACTED] (visible to Admins)"
    And a message with no type, or with a supported format's, is still visible to "dave"

  @unit
  Scenario: A tool result's own name and id are hidden with the rest of it
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a tool turn whose arguments or result are a record with its own "name" and "id"
    Then the whole record reads "[REDACTED] (visible to Admins)"
    And the tool's name and call id on the turn itself are still visible to "dave"
    And a result's own "id" and "name" are hidden, but for the tool's name on a "tool" or "function" message
    And a result's field named like a list of calls or of tools is hidden whole
    And a record with a name and an id outside a tool turn is hidden whole

  @unit
  Scenario: A structured-chat action is hidden whole
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a message holding an "action" with an "action_input", as an object or as JSON text
    Then the action and its input read "[REDACTED] (visible to Admins)", a "Final Answer" too
    And the lines of text before it are still visible to "dave"

  @unit
  Scenario: Agent frameworks' tool turns are hidden
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads AutoGen, Semantic Kernel, Gemini code execution or LangChain agent steps in a conversation
    Then each call's arguments and each result read "[REDACTED] (visible to Admins)", however the type is capitalised
    And a record that only looks like one, such as a phone call's with its "call_id", is hidden too

  # The list is what is supported: a tool call in another framework's own shape is not claimed.
  @unit
  Scenario Outline: A supported framework's tool calls are hidden
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a span that recorded a tool call as <framework> does
    Then the tool's arguments, results and definitions read "[REDACTED] (visible to Admins)"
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
    And the text before them is still visible to "dave"
    And prose that only uses the word "Action" is left as written
    And a text is hidden from the first line that holds a tag, even one the prose only names
    And everything after a step's input or result reads the placeholder until the next step label
    And an answer after a "Final Answer" label that opens a line is still visible to "dave"
    And a to-do list with "Action" labels, or a report with an "Observation" label, is left as written

  # Failing closed: a report that labels both an action and an observation reads like a tool step.
  @unit
  Scenario: A tool call an agent writes as labelled steps is hidden
    Given "dave" cannot see tool calls
    When "dave" reads an answer holding an "Action" label with an "Action Input" or "Observation" label, or an "Action Input" label alone
    Then everything from the first of those labels on reads the placeholder, numbered or in markdown, on one line or several
    And the tool's one-word name and the text after a "Thought" or "Final Answer" label that opens a line are still visible to "dave"
    And so it is on the step, on the opened trace and on its share page
    And a viewer who can see tool calls, or anyone on a project without a rule, reads the answer as captured

  # LlamaIndex's agent sends each result as a user message of its own, which has only one label.
  @unit
  Scenario: A labelled tool result in a message of its own is hidden
    Given "dave" cannot see tool calls
    When "dave" reads a conversation in which one message asks for a tool in labelled steps
    Then everything after an "Observation" label that opens a line of any other message reads the placeholder
    And so does the input of an action whose result is in another message
    And so it is where the call is a list printed after "Calling tools:", with no "Action" label
    And so it is in the input, the output, the attributes and in the prompt studio
    And a report with an "Observation" label stays visible where no message asks for a tool so, even beside a to-do list

  @unit
  Scenario: An action that holds its own arguments is hidden without a result
    Given "dave" cannot see tool calls
    When "dave" reads an answer that stops at an "Action" label with a name and its arguments in brackets, numbered or not
    Then the action reads the placeholder and the thought before it is still visible to "dave"
    And a to-do list with "Action" labels is left as written

  @unit
  Scenario: A JSON text that repeats a key shows only the value that was checked
    Given "dave" cannot see tool calls
    When "dave" reads a JSON text in which a key appears twice
    Then only the value that was checked is in the text, and no earlier one
    And a JSON text that is visible as a whole keeps its spacing
    And the opened trace still shows a question that text holds

  @unit
  Scenario: Tool definitions keep at most each definition's name
    Given "dave" cannot see tool calls
    When "dave" opens a model call whose request lists the tools it may call
    Then each tool definition's description and schema read the placeholder
    And the name of each definition listed beside the request's messages stays visible, as the messages do
    And OpenTelemetry's "gen_ai.tool.definitions" attribute is hidden whole, flat or unflattened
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
    And the trace's error text reads the placeholder
    And the error-message facet lists no values for "dave"
    And that the span and the trace failed is still shown

  # A caller repeats the error of the tool that failed under it, and nothing in the text says so.
  @unit
  Scenario: A failed span's error text is hidden whatever its type
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a failed span, in a trace with a tool call or with none
    Then its error message, stacktrace, exception and status attributes and exception events read "[REDACTED] (visible to Admins)"
    And that the span failed is still shown
    And a viewer who can see tool calls reads the error as captured

  # An error's class name is free text, so only the names runtimes and model SDKs raise are shown.
  @unit
  Scenario: Only a standard error type or an HTTP status code is shown
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a failed span whose attributes or events name an error type or an HTTP status code
    Then a standard error type, such as "TimeoutError", and a code from 100 to 599 are visible to "dave"
    And any other error type or value under those keys reads "[REDACTED] (visible to Admins)"
    And a viewer who can see tool calls reads them as captured

  @unit
  Scenario: A feedback vote stays visible and its text does not
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads the feedback sent on a trace
    Then a vote of -1, 0 or 1 is visible to "dave" and the feedback text reads "[REDACTED] (visible to Admins)"
    And any other number on an event is left out over REST and reads the placeholder in the drawer
    And a viewer who can see tool calls reads the feedback as sent

  # Only a model call's record is trusted with a cost: on any other, a tool may have written it.
  @unit
  Scenario: A coding agent's own figures stay visible on its log records
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads the log records of a coding agent's session
    Then a model call's cost, durations and token counts are visible to "dave"
    And text under any of those keys, or a cost on another record, reads "[REDACTED] (visible to Admins)"
    And a viewer who can see tool calls reads every record as captured

  @unit
  Scenario: A corrected error is withheld
    Given "dave" cannot see tool calls
    When "dave" reads a correction to the error of a span, in a trace with a tool call or with none
    Then the corrected error is withheld
    And a viewer who can see tool calls reads the correction as saved

  # The address in a media reference can be fetched on its own. A message's role does not prove
  # where its image came from: some providers send a tool's result back in a user message.
  @unit
  Scenario: Media returned by a tool is not referenced
    Given "dave" cannot see tool calls
    When "dave" reads a trace whose media references include an image a tool returned
    Then that reference is left out, whatever role it was recorded under
    And a reference whose address is still in the text shown to "dave" is kept
    And an image recorded as a part of a message is left out, since nothing says who sent it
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
    And the plain text of the user's prompt and of the reply is still visible to "dave"
    And an error's text and any other field not known to be safe are hidden

  @unit
  Scenario: Tool content on log records older than the plan's window stays hidden
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a coding-agent trace whose log records are older than the plan's visibility window
    Then a tool run's fields not known to be safe read "[REDACTED] (visible to Admins)", as on a recent record
    And a viewer who can see tool calls still reads them

  @unit
  Scenario: Hidden tool calls are redacted on every V2 read
    Given "dave" can see input and output but not tool calls, which are restricted to "Admins"
    When "dave" reads a span whose conversation and attributes carry tool calls and tool results
    Then each tool-call argument and tool result reads "[REDACTED] (visible to Admins)"
    And the message text, tool names and ids inside the span's messages are still visible to "dave"

  @unit
  Scenario: Hidden tool calls in span events are redacted
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a span whose events carry tool messages and tool calls
    Then each tool message's content and each tool call's arguments read "[REDACTED] (visible to Admins)"

  # The keys left are a fixed list, since a tool's own keys are open-ended and can sit on any span.
  @unit
  Scenario: A span keeps only the attributes that carry no content
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a tool span carrying its command, its file path and custom keys of its own
    Then each of those values reads "[REDACTED] (visible to Admins)"
    And the tool's name, call id, duration, outcome, token counts and service are still visible to "dave"
    And the same holds for a coding agent's execution phase, which repeats the tool's command
    And the custom attributes of a span that is not a tool call are hidden too
    And a viewer who can see tool calls reads every attribute as captured

  @unit
  Scenario: An event keeps only the attributes that carry no content
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads the events of any span
    Then each event's content reads "[REDACTED] (visible to Admins)" whatever the event or its span is called
    And its name, span and time, and a tool's name or a standard error type on it, are still visible to "dave"
    And a viewer who can see tool calls reads every event as captured

  @unit
  Scenario: Tool content in a trace's metadata is hidden over REST
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads over REST a trace whose metadata holds custom fields, a tool's arguments or error text
    Then those values read "[REDACTED] (visible to Admins)", as they do in the drawer
    And the trace's user, thread and labels are still visible to "dave"
    And an attribute hidden from a viewer by a custom rule is hidden in the metadata too

  # The caller names custom metadata, so a name can hold content as well as a value can.
  @unit
  Scenario: Custom metadata is hidden with its names
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a trace's metadata over REST or in its header
    Then its user, thread, customer, labels and SDK are visible to "dave", under their short names too
    And all custom metadata reads as one "[REDACTED]" entry, with no name and no count
    And a viewer who can see tool calls reads every field as captured

  # The collector also writes custom metadata on the resource, as `langwatch.metadata.*`.
  @unit
  Scenario: Resource attributes follow the rules of a trace's attributes
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads the resource of a trace, of one of its spans, or of a shared trace
    Then custom metadata on it, plain or as JSON, reads as one "[REDACTED] (visible to Admins)" entry with no name
    And any other attribute not known to be safe reads the same placeholder
    And its service, SDK, user, labels and API key id are still visible to "dave"
    And a viewer who can see tool calls reads the resource as captured

  @unit
  Scenario: Each span's resource attributes follow the project that owns the span
    Given a trace with spans from two projects, one of which hides tool calls from "dave"
    When "dave" reads the trace's resources
    Then custom metadata is hidden on that project's span and visible on the other's
    And every resource attribute of a project whose protections did not resolve is hidden

  @unit
  Scenario: A log record's resource attributes follow the same rules
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a trace's log records, recent or older than the plan's window
    Then custom metadata on a record's resource is hidden with its names
    And its service is still visible to "dave"
    And an attribute hidden from a viewer by a custom rule is hidden on the resource too
    And a viewer who can see tool calls reads the resource as captured

  @unit
  Scenario: The placeholder of a dropped category names no audience
    Given a privacy rule drops tool calls, and a trace stored before it still holds one
    When any member reads the trace
    Then the tool call reads "[REDACTED] (visible to no one)"

  @unit
  Scenario: A dropped tool call that a custom rule also limits keeps only its identity
    Given a privacy rule drops tool calls, and a custom attribute rule limits their arguments
    And a trace stored before the rules still holds a tool call
    When any member opens the trace, or the call is prepared for a message whose reader is unknown
    Then the call's name and id are still visible
    And its arguments and its result are hidden, and their text is nowhere in what is read
    And the message shows its caller's marker for each of them

  @unit
  Scenario: Hidden tool calls in trace-level span events are redacted
    Given "dave" can see input and output but not tool calls, which are restricted to "Admins"
    When "dave" opens the trace's event timeline in the drawer or on its share page
    Then each exception event's message and stacktrace read "[REDACTED] (visible to Admins)"
    And each tool message's content and each tool call's arguments read the same placeholder
    And a user or assistant message event's content reads it too, while its name, span and time are shown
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
    And a corrected trace input or output reads the audience placeholder
    And when the read cannot tell which spans are tool calls, every corrected span content is withheld

  @unit
  Scenario: A corrected span tied to a tool call by any of its attributes is withheld
    Given "dave" cannot see tool calls
    When "dave" reads a correction whose attributes give a span a tool call's id or its tool's name, nested or dotted
    Then the span's corrected content is withheld, as it is on a captured span with that attribute
    And a viewer who can see tool calls reads the correction as saved

  @unit
  Scenario: Tool content in corrected trace metadata is hidden like captured metadata
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a correction to a trace's metadata holding a tool's arguments, result or error text
    Then those values read "[REDACTED] (visible to Admins)", as they do in captured metadata
    And corrected custom fields read it too, while corrected labels are still visible to "dave"
    And a viewer who can see tool calls reads the correction as saved

  # The correction read on its own keeps the names, so that a save can put back what was hidden.
  @unit
  Scenario: A corrected custom field's name is hidden where the correction is applied
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a trace with a correction to its custom metadata applied
    Then the corrected custom fields read as the one "[REDACTED]" entry captured ones do
    And corrected labels are still visible to "dave"
    And a viewer who can see tool calls reads every corrected field as saved

  @unit
  Scenario: Corrected attributes hide output and system text as captured ones do
    Given "dave" can see captured input but not its output, or not the system prompt, which are restricted to "Admins"
    When "dave" reads a correction to a span's attributes
    Then each corrected output or system attribute reads "[REDACTED] (visible to Admins)", as the captured one does
    And the other corrected attributes are there
    And a viewer who can see everything reads the correction as saved

  @unit
  Scenario: A correction stored earlier is hidden when it is opened
    Given a correction already stored with output or system text "dave" may not read
    When "dave" opens the trace, with nothing saved again
    Then he sees only the placeholder, in the correction and in the corrected trace
    And the stored correction is unchanged

  @unit
  Scenario: A save beside a hidden corrected output or system attribute keeps its stored text
    Given a stored correction holding an output or system attribute "dave" reads as its placeholder
    When "dave" saves another edit of the span, sending that placeholder back unchanged
    Then the stored correction keeps the stored text and holds his edit
    And the answer to his save and his next reads, alone or laid over the trace, show only the placeholder

  @unit
  Scenario: A copy of hidden text in a correction is hidden too
    Given "dave" can see captured input but not its output, which is restricted to "Admins"
    And a correction repeats the captured or the corrected output in its own attributes, input or error
    When "dave" reads the correction
    Then each copy reads "[REDACTED]", as a copy in a captured attribute does
    And so does a copy of output that was already masked in part
    And the other corrected values are there as saved
    And a viewer who can see everything reads the correction as saved

  @unit
  Scenario: A save beside a hidden copy keeps its stored text
    Given a stored correction holding copies "dave" reads as redacted
    When "dave" saves another edit of the span, sending those values back unchanged
    Then the stored correction keeps every copy as stored and holds his edit
    And the answer to his save and his next reads show none of the hidden text
    And a save that changes the text around a hidden part is refused, leaving the correction as it was

  @unit
  Scenario: A save changing a hidden corrected output beside a copy of it is refused
    Given a stored correction holding an output "dave" may not read, and a copy of it in another attribute
    When "dave" saves the correction with that output changed and the copy's placeholder unchanged
    Then the save is refused, naming the field that holds the output, and the stored correction is unchanged
    And so is a save changing an output that nothing else repeats
    And a save leaving that output out keeps it as stored
    And a saver who can see everything changes or removes the output as before

  @unit
  Scenario: A suggestion changing a hidden corrected output beside a copy of it is withheld
    Given a stored correction of a span's or the trace's output "dave" may not read, and a copy of it in an attribute
    When "dave" replaces or withdraws that corrected output through a suggestion
    Then nothing is written, the answer says it was withheld, and the stored correction is unchanged
    And so is a suggestion on a corrected input that repeats an output "dave" may not read
    And his next read shows only placeholders for that text
    And a suggestion from an author who can see everything is stored

  @unit
  Scenario: A corrected error past the plan's window hides a copy of the output
    Given a trace older than the plan's window whose output "dave" may not read
    And a corrected error on it quotes the captured output
    When "dave" reads the correction
    Then the error is there and the message quoting the output reads "[REDACTED]"

  @unit
  Scenario: A corrected input or output holding a system message is withheld
    Given "dave" cannot see the system prompt, which is restricted to "Admins"
    And a correction to a span's or the trace's input or output holds a system message, as messages or as JSON text
    When "dave" reads the correction
    Then that corrected value is withheld and the other corrected values are there as saved
    And a corrected value holding no system message is there as saved
    And a viewer who can see everything reads the correction as saved

  @unit
  Scenario: A corrected attribute or metadata value reads without its system message
    Given "dave" cannot see the system prompt, which is restricted to "Admins"
    And a corrected attribute or metadata value holds a system message, as messages or as JSON text
    When "dave" reads the correction, alone or laid over the trace
    Then the value is there without that message, as a captured one reads
    And one that can't be read without it reads "[REDACTED] (visible to Admins)"
    And a viewer who can see everything reads the correction as saved

  @unit
  Scenario: A save beside a withheld corrected system message keeps the stored value
    Given a stored correction whose input holds a system message "dave" may not read
    When "dave" saves another edit of the span
    Then the stored correction keeps that input as stored and holds his edit
    And the answer to his save and his next reads show none of the system message
    And a save that sends another value for that input is refused, leaving the correction as it was

  @unit
  Scenario: A save changing the type that hides a corrected output is refused
    Given a stored correction makes a model call a tool call and corrects its output
    And "dave" can see input and output but not tool calls, so that output is withheld from him
    When "dave" changes the corrected type to a model call, or takes that correction off, and saves
    Then the save is refused, naming the output, and the stored correction is unchanged
    And a save that keeps the type is stored, with the output as stored
    And a saver who can see everything changes the type as before

  @unit
  Scenario: Content under a dotted key is hidden like the content key itself
    Given "dave" cannot see input, output, the system prompt or tool calls, which are restricted to "Admins"
    When "dave" reads an attribute whose dotted key continues a content key, as "gen_ai.completion.0.content" does
    Then it reads "[REDACTED] (visible to Admins)", as the content key itself does
    And message roles, finish reasons, model names, ids and token counts are still visible to "dave"

  @unit
  Scenario: Content joined from coding-agent logs passes the same protections
    Given "dave" cannot see captured input or tool calls
    When "dave" reads a coding-agent trace whose span content is joined from its log records
    Then the joined content is redacted exactly as captured content would be

  # Claude Code keeps its question and answer in log records, joined onto the spans at read time.
  @unit
  Scenario: A coding agent's trace shows its text over REST where a joined span shows it
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads over REST a stored Claude Code trace with its spans, alone, by conversation or in a list
    Then the trace's question and answer are visible to "dave", as they are on the joined span
    And the trace's log records are read once for it

  @unit
  Scenario: Joined text a span hides stays hidden on the trace
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" opens a coding-agent trace whose joined span is a tool call, or whose logs hold no text
    Then the trace's input and output read "[REDACTED] (visible to Admins)"
    And a side "dave" may not see at all stays hidden, whatever the joined spans show
    And a trace older than the plan's window shows only the preview of its own text

  # The plan's preview is cut from what the trace itself stored, before the join.
  @unit
  Scenario: Content joined from coding-agent logs is not cut to the plan's preview
    Given a coding-agent trace older than the plan's visibility window, on a project with no rule
    When a viewer reads it with the content joined from its log records
    Then the joined content reads in full and the stored content keeps its preview

  @unit
  Scenario: A trace read without its spans hides its input and output
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" searches traces without asking for spans
    Then each result's input and output read "[REDACTED] (visible to Admins)", whatever its root span is
    And a viewer who can see tool calls reads them as captured

  @unit
  Scenario: A session's previews are hidden
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads the Sessions lens
    Then each session row's input and output previews read "[REDACTED] (visible to Admins)"
    And a session whose latest trace recorded neither shows none
    And a viewer who can see tool calls reads the previews as captured

  @unit
  Scenario: Tool input and result keys are hidden on a span of any type
    Given "dave" cannot see tool calls, which are restricted to "Admins"
    When "dave" reads a span not typed as a tool call whose content carries "tool_input", "tool_output", "tool_parameters" or "function_args" keys
    Then each of those values reads "[REDACTED] (visible to Admins)", as does any field beside them
    And a viewer who can see tool calls reads those values as captured

  @unit
  Scenario: Facet values of tool-call content are withheld
    Given "dave" cannot see tool calls
    When "dave" asks for the values of a tool-call attribute or a captured input or output attribute
    Then the values are withheld
    And the values of an attribute known to carry no content are still offered

  # A facet does not know the span or event a value came from, so only the fixed list of keys that
  # carry no content is offered.
  @unit
  Scenario: Facet values under an unlisted attribute are withheld
    Given "dave" cannot see tool calls
    When "dave" asks for the values of "tool_input", a custom attribute, an error type or an event's "content"
    Then the values are withheld, as they are on the span itself
    And the values of a tool's name, a model and a token count are still offered
    And a viewer who can see tool calls is offered all of them

  @unit
  Scenario: The event facet lists only the metric values the timeline shows
    Given "dave" cannot see tool calls
    When "dave" opens the sidebar of a project whose events carry metrics
    Then each event's name is listed, and of its metric values only a feedback event's votes
    And a vote the timeline hides from "dave" is not listed either
    And a viewer who can see tool calls is offered every value

  @unit
  Scenario: A filter on an unlisted attribute matches nothing
    Given "dave" cannot see tool calls
    When "dave" filters traces on a "tool_input" or custom attribute, of a span or of an event
    Then the filter matches nothing
    And a filter on a tool's name or a model still applies
    And a viewer who can see tool calls filters on all of them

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
    Then the user's input and the model's answer are still visible to "dave"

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
  Scenario: Prompt variables are hidden in the prompt studio
    Given "dave" may read input and output but not tool calls, which are restricted to "Admins"
    When "dave" opens a model call with prompt variables, its own or from the span that compiled the prompt
    Then each variable reads "[REDACTED] (visible to Admins)" and keeps its name
    And a viewer who can see tool calls reads every variable as captured

  @unit
  Scenario: A tool message marked by its type or call id is hidden in the prompt studio
    Given "dave" may read input and output but not tool calls, which are restricted to "Admins"
    When "dave" opens a model call with a message that only its type or its tool call id ties to a tool
    Then that message's content reads "[REDACTED] (visible to Admins)"
    And the conversation keeps the messages and roles it has for a viewer who can see tool calls

  @unit
  Scenario: The prompt studio shows each message as the opened step does
    Given "dave" may read input and output but not tool calls, which are restricted to "Admins"
    When "dave" opens the same model call as a step and in the prompt studio
    Then each message reads the same in both, judged by the whole conversation it is in
    And an assistant's JSON answer is visible in both, unless the conversation holds a tool's mark

  @unit
  Scenario: The prompt-studio span read withholds the conversation from a viewer who cannot read it
    Given "dave" cannot read captured input
    When "dave" opens a model call in the prompt studio
    Then its messages, system prompt, prompt variables and error text are withheld
    And its model and settings are still shown

  @integration
  Scenario: The drawer marks dropped tool calls as hidden, not as never stored
    Given a privacy rule drops tool calls
    When a member opens a step in the trace drawer
    Then the marker reads "Tool calls hidden"
    And its tooltip reads "A privacy rule drops tool calls, so they are not shown here."
    And nothing says the tool calls were not stored

  @integration
  Scenario: The trace summary notice never says dropped tool calls were removed before storage
    Given a privacy rule drops tool calls, alone or with other content
    When a member opens the trace summary
    Then the notice says a privacy rule drops them, so they are not shown here
    And it does not say they were dropped before they were stored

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
  Scenario: A trace leaves out a field copied from a restricted attribute
    Given a trace whose user, conversation, service and models come from its attributes
    And a rule that restricts one of those attributes to an audience the viewer is not in
    When the viewer opens the trace or sees it in the list
    Then the field copied from that attribute is empty and the others are shown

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

  @unit
  Scenario: A save naming a span twice is refused
    Given a stored correction of a span
    When someone saves a correction that names that span twice
    Then the save is refused, saying each span can be named only once
    And the stored correction is unchanged

  @unit
  Scenario: A suggestion is stored on an older correction naming a span twice
    Given an older stored correction that names a span twice, of which reads apply the last entry
    When someone suggests an input or output on that span or on the trace, or takes one back
    Then only the entry reads apply is changed, and the earlier one stays as stored
    And a suggestion over a value its author may not read is withheld, leaving both as they were

  @unit
  Scenario: A very deeply nested correction still reads, its deepest part hidden
    Given a stored correction whose attributes nest far deeper than a read looks into
    When a viewer some content is hidden from reads the correction
    Then the read answers, with the hidden content and every copy of it redacted
    And a part nested too deep to check reads "[REDACTED]", and saving another edit keeps it as stored
    And a viewer who can see everything reads the correction as saved
