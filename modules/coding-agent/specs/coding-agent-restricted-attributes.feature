@coding-agent
Feature: Coding agent sessions follow the attribute rules
  As someone responsible for a project's privacy rules
  I want a restricted attribute to read the same on the session screens as on a trace
  So that one rule covers every place its value is shown

  A session row, its events and its list copy some of their fields out of attributes the agent
  sent: who ran it, on which branch, with which model and tools. Counts, times and costs are
  not copies of one, so no rule hides them.

  Rule: A field copied from a restricted attribute reads empty

    @unit
    Scenario: Every session and event field is known by the attribute it is copied from
      When the fields of a session, an event and a sessions list row are read
      Then each text field is listed with its attributes, or as not copied from one

    @unit
    Scenario: A session leaves out the fields copied from a restricted attribute
      Given a rule restricts the branch and the model from a viewer
      When that viewer reads the recent sessions, the sessions list or the session of a trace
      Then the branches, the pull requests found by them and the models read empty
      And the counts, the costs and the other fields read as recorded
      And a viewer the rule names reads every field

    @unit
    Scenario: A session's events leave out the fields copied from a restricted attribute
      Given a rule restricts the model from an API key
      When that key reads a session's events
      Then each event's model reads empty and its tokens read as recorded

    @unit
    Scenario: The Sessions lens leaves out the fields copied from a restricted attribute
      Given a rule restricts the branch and the session title from a viewer
      When that viewer reads the Sessions lens
      Then its coding agent sessions show neither, and no pull request found by the branch
      And no pull request is looked up when a rule restricts only the repository's host

  Rule: Sessions are not listed or looked up by a restricted id

    @unit
    Scenario: A read that names sessions is refused when their id is restricted
      Given a rule restricts the conversation id from a viewer
      When that viewer reads the recent sessions, the sessions list, a session's last turn or its events
      Then the read is refused as withheld attribute values

    @integration
    Scenario: The sessions list says why it was refused
      Given the sessions list is refused because a rule restricts the conversation id
      When the viewer opens the Sessions page
      Then the page says a rule restricts the attribute and who to ask for access

    @unit
    Scenario: Sessions are refused for now while the rules cannot be read
      Given the project's privacy rules cannot be read
      When a viewer reads the recent sessions, the sessions list, a session's last turn or its events
      Then the refusal says the rules cannot be read right now, as a temporary fault

  Rule: Pull request usage follows the rules of each project that contributed

    @unit
    Scenario: A project whose branch is restricted contributes nothing to a pull request
      Given a rule restricts the branch on one of the projects behind a pull request
      When a caller outside its audience reads the pull request's usage
      Then the usage is read again without that project
      And the other projects' usage is answered

    @unit
    Scenario: Pull request usage leaves out restricted models, titles and session ids
      Given a rule restricts the model and the conversation id on a project behind a pull request
      When a caller outside its audience reads the pull request in full
      Then that project's models and the split per model are left out
      And its sessions are not listed, while the totals still count them

    @unit
    Scenario: A project whose rules cannot be read contributes nothing
      Given the privacy rules of a project behind a pull request cannot be read
      When a caller reads the pull request's usage
      Then the usage is read again without that project

    @unit
    Scenario: A project's own key reads pull request usage as an unknown reader
      Given a pull request's usage is read with a project's own key, which names no person
      When the privacy rules of the projects behind it are read
      Then they are read for an unknown reader, not for the project's owner

    @unit
    Scenario: Personal pull request usage follows the rules read beside its rows
      Given a project whose branch a viewer may read when the page asks
      And a rule restricts the branch before the usage is read
      When the viewer reads the pull request usage of that personal project
      Then no pull request and no branch is answered
