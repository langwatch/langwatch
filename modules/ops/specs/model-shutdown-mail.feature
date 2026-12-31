Feature: Email before a model an organization uses shuts down
  A provider announces the day a model shuts down, and every call to it fails from then on. The
  catalogue knows the day (modules/model-provider/contract/src/catalog/model-shutdowns.ts), so
  LangWatch emails the organization's admins 14 days and 3 days before it, naming each project and
  what in it uses the model. The email recommends no model and changes nothing.

  What uses a model: an enabled online evaluation, a published workflow, a default model that topic
  clustering or an evaluator without a model of its own runs on, and an evaluator or a prompt used
  in the last 30 days. The announced days are those of each provider's own API, so a model called
  through Azure, Bedrock, Vertex, an address of the customer's own or a custom model is left out.

  Off until the release flag release_model_shutdown_mail_enabled is switched on, per organization
  or for everyone.

  Background:
    Given ACME has the release flag on
    And an online evaluation of ACME calls a model that shuts down on 14 January 2027

  @unit
  Scenario: The first email goes out 14 days before the shutdown
    When the daily run passes on 30 December 2026
    Then no email is sent
    When the daily run passes on 31 December 2026
    Then each admin of ACME gets one email naming the model, the day, the project and the online evaluation

  @unit
  Scenario: The reminder goes out 3 days before the shutdown
    Given ACME got the first email
    When the daily run passes on 11 January 2027
    Then each admin of ACME gets the email again, marked as a reminder

  @unit
  Scenario: An organization that starts using the model late gets one email without the word reminder
    Given ACME got no email about the model
    When the daily run passes on 12 January 2027
    Then each admin of ACME gets one email that is not called a reminder

  @unit
  Scenario: The same email is never sent twice
    When the daily run passes twice on 31 December 2026, and again on 1 January 2027
    Then each admin of ACME gets one email

  @unit
  Scenario: A run that stops after recording an email does not send it again
    Given the email of ACME is recorded and sending it fails
    When the daily run passes again
    Then no email is sent

  @unit
  Scenario: Nothing is sent from the day the model shuts down
    When the daily run passes on 14 January 2027
    Then no email is sent

  @unit
  Scenario: An organization without the release flag is not emailed
    Given ACME has the release flag off
    When the daily run passes on 31 December 2026
    Then no email is sent and nothing is recorded

  @unit
  Scenario: A deployment without mail sends and records nothing
    Given a self-hosted deployment with no mail gateway
    When the daily run passes on 31 December 2026
    Then no email is sent and nothing is recorded

  @unit
  Scenario: A model that is not called at its provider's own API is left out
    Given every project of ACME calls the model through its own address, or added it as a custom model
    When the daily run passes on 31 December 2026
    Then no email is sent

  @unit
  Scenario: Nothing on a model called through another provider, an own address or a custom model is listed
    Given an online evaluation, a published workflow, a prompt, an evaluator and a default model of ACME
    When each of them calls the model through Azure, Bedrock, Vertex, an own address or a custom model
    Then the email lists none of them

  @unit
  Scenario: Nothing on a provider that is switched off is listed
    Given an online evaluation, a published workflow, a prompt, an evaluator and a default model of ACME
    When the project has switched the model's provider off
    Then the email lists none of them, because none of them calls the model

  @unit
  Scenario: Who the email would go to is read without sending it
    When staff access asks who the email about 14 January 2027 would go to
    Then each organization answers how many admins would get it and how much it would name
    And it answers whether the release flag is on and which of the emails already went out
    And no email is sent and nothing is recorded

  @unit
  Scenario: The names a line leaves out can be found in the list it links to
    Given 7 online evaluations of one project use the model
    When the daily run passes on 31 December 2026
    Then the email names 5 of them, and "2 more" opens the project's online evaluations

  @unit
  Scenario: Every project that uses the model is named
    Given 23 projects of ACME use the model
    When the daily run passes on 31 December 2026
    Then the email lists what uses the model in the first 20
    And it names the other three, each with a link to the project

  @unit
  Scenario: Only evaluators and prompts used in the last 30 days are named
    Given an evaluator and a prompt of ACME on the model that ran last week
    And an evaluator and a prompt of ACME on the model that did not run for 30 days
    When the daily run passes on 31 December 2026
    Then the email names the first two and not the other two

  @unit
  Scenario: A prompt shared with the organization counts where another project runs it
    Given a prompt on the model that the whole organization can use, run last week by another project
    When the daily run passes on 31 December 2026
    Then the email names the prompt under its own project

  @unit
  Scenario: A published workflow is named and has to be published again
    Given a published workflow of ACME on the model
    When the daily run passes on 31 December 2026
    Then the email names the workflow and says to publish it again after the change

  @unit
  Scenario: The default model is named with what runs on it
    Given the default model of a project shuts down on 14 January 2027
    And topic clustering and 3 evaluators without a model of their own run on it
    When the daily run passes on 31 December 2026
    Then the email names the default model with topic clustering and the 3 evaluators

  @unit
  Scenario: A default model that nothing runs on is not named
    Given the default model of a project shuts down on 14 January 2027
    And topic clustering has not run lately and no evaluator without a model of its own was used
    When the daily run passes on 31 December 2026
    Then the email does not name the default model

  @unit
  Scenario: Somebody's personal project is named to its owner only
    Given an admin's personal project uses the model, and so does a shared project
    When the daily run passes on 31 December 2026
    Then the owner's email names both projects
    And the other admins' email names the shared project only

  @unit
  Scenario: Only active admins with an address are emailed
    Given an admin whose account is deactivated and an admin with no address
    When the daily run passes on 31 December 2026
    Then only the other admins are emailed

  @unit
  Scenario: An organization that cannot be read does not stop the others
    Given two organizations use the model and the first cannot be read
    When the daily run passes on 31 December 2026
    Then the admins of the second are emailed

  @unit
  Scenario: The run passes once a day
    When the process wakes every hour
    Then it asks for one run a day, the first at once
    And a failed run waits for the next day

  @unit
  Scenario: The saved evaluators without a model of their own are read per project
    Given a judge that names no model, a judge on a model of its own and a text rule
    When what runs on the project's default models is read
    Then only the first is answered

  @integration
  Scenario: The prompts on a model are named across every project from what still runs
    Given a prompt whose latest or tagged version is on the model
    And a deleted prompt and one whose version on the model was replaced
    When the prompts on the model are read
    Then only the first is named, with its project and whether the whole organization can use it

  @integration
  Scenario: The prompts a project ran are read from its traces
    Given traces in the range that name prompts, some of them twice, and an older trace
    When the prompts the range ran are read
    Then each prompt of the range is answered once and the older trace's is not
