Feature: Email before a model an organization uses shuts down
  A provider announces the day a model shuts down, and every call to it fails from then on. The
  catalogue knows the day (modules/model-provider/contract/src/catalog/model-shutdowns.ts), so
  LangWatch emails the organization's admins 14 days and 3 days before it, naming each project and
  what in it uses the model. A run sends an admin at most one email per organization, whatever the
  number of models and days. The email recommends no model and changes nothing.

  What uses a model: an enabled online evaluation, a published workflow, a default model that topic
  clustering or an evaluator without a model of its own runs on, and an evaluator or a prompt used
  in the last 30 days. A prompt that only simulations run is not counted: they leave no prompt on
  their spans. The announced days are those of each provider's own API, its regional addresses
  included, so a model called through Azure, Bedrock, Vertex or an address of the customer's own is
  left out.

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
  Scenario: One email names every model that shuts down within 14 days
    Given ACME uses models that shut down on 14, 20 and 22 January 2027 and got no email yet
    When the daily run passes on 8 January 2027, and again on 9 January
    Then each admin of ACME gets one email that gives each model its day, the earliest first

  @unit
  Scenario: The reminder names only the models of its day
    Given ACME got one email about models that shut down on 14 and 22 January 2027
    When the daily run passes on 11 January 2027
    Then each admin of ACME gets a reminder about the model of 14 January and no other

  @unit
  Scenario: A reminder and a first email due on the same day are one email
    Given ACME got the first email about the model of 14 January
    And ACME started to use a model that shuts down on 22 January 2027
    When the daily run passes on 11 January 2027
    Then each admin of ACME gets one email that names both and is not called a reminder

  @unit
  Scenario: A model used later is told on its own
    Given ACME got the first email about the model of 14 January
    And ACME started to use another model that shuts down on the same day
    When the daily run passes on 5 January 2027, and again on 6 January
    Then each admin of ACME gets one more email, which names the other model only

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
  Scenario: A deployment without mail or a public address sends and records nothing
    Given a self-hosted deployment with no mail gateway, or with no public address for the links
    When the daily run passes on 31 December 2026
    Then no email is sent and nothing is recorded

  @unit
  Scenario: A model that is not called at its provider's own API is left out
    Given every project of ACME calls the model through its own address, listed there as a custom model or not
    When the daily run passes on 31 December 2026
    Then no email is sent

  @unit
  Scenario: Nothing on a model called through another provider or an own address is listed
    Given an online evaluation, a published workflow, a prompt, an evaluator and a default model of ACME
    When each of them calls the model through Azure, Bedrock, Vertex or an own address
    Then the email lists none of them

  @unit
  Scenario: What calls OpenAI at a regional address is listed
    Given ACME calls OpenAI at its EU address, whose models were added as custom ones on saving it
    When the daily run passes on 31 December 2026
    Then the email lists what uses the model as for OpenAI's default address

  @unit
  Scenario: A guardrail a virtual key runs is listed without a run
    Given a guardrail of ACME on the model that a working virtual key runs, which leaves no run
    And another guardrail on the model that nothing ran
    When the daily run passes on 31 December 2026
    Then the email names the first and not the other

  @unit
  Scenario: What needs no run is still named when the runs cannot be read
    Given the evaluation runs or the traces of the last 30 days cannot be read
    When the daily run passes on 31 December 2026
    Then the email names the online evaluations and published workflows on the model
    And the evaluators and prompts it could not check are left out, and that is logged

  @unit
  Scenario: Nothing on a provider that is switched off is listed
    Given an online evaluation, a published workflow, a prompt, an evaluator and a default model of ACME
    When the project has switched the model's provider off
    Then the email lists none of them, because none of them calls the model

  @unit
  Scenario: Who the email would go to is read without sending it
    When staff access asks who the email about 14 January 2027 would go to
    Then each organization answers how many admins would get it and how much it would name
    And it answers whether the release flag is on and which of the emails already went out, also
      when the day is weeks ago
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
    And it says to publish a workflow again when any of the 23 has one

  @unit
  Scenario: Something saved without a name is still listed
    Given an online evaluation of ACME on the model has no name
    When the daily run passes on 31 December 2026
    Then the email lists it as "Unnamed", with a link that opens it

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
    But not when the project that ran it calls the model through an address of its own

  @unit
  Scenario: A published workflow is named and has to be published again
    Given a published workflow of ACME on the model
    When the daily run passes on 31 December 2026
    Then the email names the workflow and says to publish it again after the change
    When an evaluator stays on an older version of the workflow and only that one is on the model
    Then the email also says to set the evaluator to the new version

  @unit
  Scenario: The default model is named with what runs on it
    Given the default model of a project shuts down on 14 January 2027
    And topic clustering and 3 evaluators without a model of their own run on it
    When the daily run passes on 31 December 2026
    Then the email names the default model with topic clustering and the 3 evaluators

  @unit
  Scenario: An evaluation without a saved evaluator counts for the default model
    Given an older online evaluation that holds its settings itself and names no model
    And one that names a model of its own, one that calls no model and one that is switched off
    When the default model shuts down on 14 January 2027
    Then only the first counts for the default model

  @unit
  Scenario: An evaluator runs on the default model at the version its evaluation pins
    Given an online evaluation that pins an evaluator to its production version
    When only that version names no model of its own
    Then the evaluator counts for the default model
    When only the latest version names no model of its own
    Then the evaluator does not count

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
  Scenario: What one admin was told does not keep the email from another
    Given only an admin's personal project used the model, and its owner got the first email
    And a shared project of ACME started to use the model
    When the daily run passes on 5 January 2027, and again on 6 January
    Then each other admin of ACME gets one first email, which names the shared project
    And the owner gets no second first email
    When the owner already got the reminder too
    Then the other admins' email is still not called a reminder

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
    When what runs on the project's default model is read
    Then only the first is answered, with the labels whose version names no model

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