Feature: LangWatchQL reads a restricted custom attribute only for who may see it

  As an organization that restricts a custom attribute in its data privacy settings
  I want LangWatchQL to answer it to the same readers the trace view shows it to
  So that one rule holds wherever the attribute is read

  # A rule names an attribute by its key, or by a pattern with "*", and an audience. The caller's
  # rules are resolved where their right to captured input, output and tool calls is, and apply to
  # every LangWatchQL caller: the REST query, the CLI and the MCP server, dashboard charts, the SQL
  # editor and its export, Langy, online evaluation passes and saved queries.
  # Machinery: modules/analytics/process/src/rules/lwql-hidden-attributes.rules.ts.

  Background:
    Given a rule restricts the attributes "metadata.salary_band" and "acme.payroll.*" to the "People" group

  Rule: An attribute map leaves out the attributes restricted from the caller

    @integration
    Scenario: A member outside the audience reads the attributes without the restricted ones
      Given traces, spans, log records, metric records, coding session events and evaluations whose attributes hold them
      When a member of no such group reads an attribute map, by key, whole, or through any map function
      Then the restricted keys and their values are not in the answer
      And every other attribute is

    @integration
    Scenario: A member of the audience reads the restricted attributes
      When a member of the "People" group reads the same attribute maps
      Then the restricted keys and their values are in the answer

    @integration
    Scenario: A restricted attribute cannot be found by filtering, grouping or joining
      When a member of no such group filters, groups, orders or joins on a restricted key
      Then the key reads as absent on every row

    @integration
    Scenario: A rule on a key nested in an attribute's JSON withholds that attribute
      Given an attribute whose value is a JSON object, and a rule that names a key inside it
      When a member outside the rule's audience reads the attribute map
      Then the attribute is not in the answer, as the trace view hides that key

    @integration
    Scenario: A nested key is compared as a whole key
      Given attributes whose JSON values hold a key that contains the restricted name, and one written with an escape
      When a member outside the rule's audience reads the attribute map
      Then the first attribute is in the answer
      And the second is not, since an escaped key is not told apart

    @unit
    Scenario: A rule on one spelling of an attribute covers the others
      Given a metadata key, a user, a conversation, a customer and labels, each stored under several names
      When a rule names one of those names
      Then it also covers the others
      And so does a wildcard that matches one of them
      And a rule on an attribute covers the attribute copied from it

    @integration
    Scenario: A query key reads a restricted attribute only when the rule names it
      When a project's key, an API key, and an API key the rule names each read the attribute map over REST
      Then only the key the rule names is answered the restricted attributes

    @integration
    Scenario: An online evaluation's pass reads without the restricted attributes
      When a pass runs a statement that selects an attribute map
      Then the restricted keys are not in its rows

  Rule: A column that holds attributes in one text is withheld like captured content

    @unit
    Scenario: A column holding whole attribute records is refused to a caller with restricted attributes
      When a member of no such group names a column that stores a record's attributes as one text
      Then the query is refused, naming "attributes" as what they are missing
      And the schema lists the column as unavailable to them
      And a wildcard is refused, as for any withheld column

    @unit
    Scenario: A column copied from a restricted attribute is refused
      Given a rule that restricts "metadata.team"
      When a member outside its audience names a column copied from that attribute
      Then the query is refused
      And a column copied from another attribute is still read

    @unit
    Scenario: A conversation's traces are not named when its id is restricted
      Given a rule on the conversation id
      When a member outside its audience asks thread_traces for the traces of a conversation
      Then no trace id is read or answered

    @unit
    Scenario: Every catalogue column that holds attributes is covered
      Then each string map, each column of attribute names, and each column named for attributes or a stored payload, is left without the restricted keys or withheld

    @unit
    Scenario: Every catalogue column copied from an attribute is covered
      Then each text column of the captured data is listed with the attribute it is copied from, or as holding none

  Rule: The caller's rules are resolved as their captured content is

    @unit
    Scenario: A member's restricted attributes follow their role, ownership and groups
      Given rules that restrict attributes to admins, to the project owner and to a group
      Then each member is held back only from the attributes whose audience does not name them

    @unit
    Scenario: Every attribute is withheld when the policy cannot be read
      Given the data privacy policy cannot be read
      Then no attribute is answered to any caller

  Rule: A caller with nothing restricted is unchanged

    @unit
    Scenario: A statement is sent as written when no attribute is restricted from the caller
      When a caller with no restricted attribute runs a statement
      Then it is sent byte for byte
      And so is a statement of any caller that names no attribute map

    @unit
    Scenario: A time bound still limits what is read when attributes are withheld
      Given a statement that bounds a view's time and reads its attribute map
      When it is sent for a caller with restricted attributes
      Then the bound is applied where the map is read, and the floored view still answers it

    @unit
    Scenario: A statement the rewrite cannot keep safe is refused
      When a caller with restricted attributes names a view's columns by position, or a WITH by that view's name
      Then the statement is refused before it runs

  Rule: The dashboard filter picker offers no value of a restricted attribute

    @unit
    Scenario: The metadata value picker is empty for a restricted key
      When a member of no such group asks for the values of a restricted metadata key
      Then no value is offered and nothing is read
      And the values of another key are offered as before

    @unit
    Scenario: A read the platform makes for itself is offered no restricted value
      When the platform asks for the values of a restricted metadata key for no one member
      Then no value is offered and nothing is read

    @unit
    Scenario: The user, thread, customer and label pickers are empty when their attribute is restricted
      When a member outside the rule's audience opens the picker of a field filled from a restricted attribute
      Then no value is offered and nothing is read

    @unit
    Scenario: The metadata pickers leave out restricted keys
      When a member outside the rule's audience opens the metadata key picker, or the values of a key that holds JSON
      Then the names of restricted keys are not offered
      And neither are the JSON values that hold a restricted key

  Rule: A chart is not grouped, filtered or measured by a restricted attribute

    @unit
    Scenario: A chart grouped by a restricted attribute is refused
      When a member outside the rule's audience opens a chart grouped by the user, thread, customer, label, model or span type the rule restricts
      Then the chart is refused, saying it uses a restricted attribute
      And a chart without that grouping is answered

    @unit
    Scenario: A chart filtered by a restricted attribute is refused
      When a member outside the rule's audience opens a chart, a list of documents or feedback, or a filter picker narrowed by a restricted attribute
      Then it is refused, saying it uses a restricted attribute

    @unit
    Scenario: A chart that leaves out an origin is refused when the origin is restricted
      When a member outside the rule's audience opens a chart that leaves out the traces of an origin
      Then the chart is refused, saying it uses a restricted attribute
      And a chart that leaves out only Langy's own traces, as the charts page asks, is answered

    @unit
    Scenario: A chart counts the same with and without Langy's traces when the origin is restricted
      When a member outside the rule's audience opens a chart, asking to leave Langy's own traces out or not
      Then both leave them out, so the two counts cannot be compared

    @unit
    Scenario: The privacy rules are read once for a chart, and only when it needs them
      When a member opens a chart grouped by an attribute
      Then the project's rules are read once
      And they are not read for a chart that reads no attribute and leaves out Langy's own traces

    @unit
    Scenario: A chart measured by a restricted attribute is refused
      When a member outside the rule's audience opens a chart measured by a value taken from the attribute, or counted for one type of event under a rule on the event type
      Then the chart is refused, saying it uses a restricted attribute

    @unit
    Scenario: The documents an app used are refused when a rule hides them
      Given a rule on the retrieved documents, on captured input or output, or on tool calls
      When a member outside its audience opens the list of the documents used most
      Then the list is refused, saying it uses restricted documents

    @unit
    Scenario: A chart refused while the policy cannot be read may be read again
      Given the data privacy policy cannot be read
      When a member, or an API key, opens a chart grouped or filtered by an attribute, or the list of the documents used most
      Then it is refused for now, saying the rules could not be read, and the caller may try again
      And a chart that reads no attribute is answered

    @unit
    Scenario: A chart of an aggregate project follows the rules of every project it reads
      Given an aggregate project, and a rule on one of the projects it reads
      When a chart of the aggregate is read with an API key outside the rule's audience
      Then the chart is refused, as it is for a member

    @unit
    Scenario: A chart that names no value of a restricted attribute is answered
      When a member outside the rule's audience counts the users, or leaves the filter on a restricted attribute empty
      Then the chart is answered
      And an average of a restricted event score is refused

    @unit
    Scenario: A chart read with an API key follows the rule's audience
      When a chart is read with the API key the rule names, and with another
      Then only the named key is answered

    @unit
    Scenario: A scheduled read is refused only when its groups are shown to people
      When a chart grouped by a restricted attribute is read for no one member
      Then it is answered
      And it is refused when its groups are shown to people

    @unit
    Scenario: Feedback is listed without its restricted details
      When a member outside the rule's audience lists the feedback left on messages
      Then the restricted details and scores are left out
      And the type of the event reads as redacted when a rule restricts it
