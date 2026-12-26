Feature: LangWatch Models overview
  As someone choosing LangWatch's own judge, eval and PII models
  I want one page that names each model, prices it and shows the first call
  So that I can start using them without reading anything else

  The page lists the four hosted models from the catalogue, so a model added there appears
  here with no page change. The quickstart is one Decisions call, shown only where the
  organization has the models API and the deployment is LangWatch cloud.

  Rule: The cards are the hosted catalogue

    @unit
    Scenario: The cards equal the hosted model list
      Given an administrator opens the Models overview
      Then there is one card for each hosted model, in catalogue order
      And each card shows its name, its id and its description

    @unit
    Scenario: A price that is an average says it is an average
      Given an administrator opens the Models overview
      Then the Evals and Judge cards say their prices are averages
      And the Instant and PII cards do not

    @unit
    Scenario: A price says what it is per and whether output is included
      Given a listed price
      When its card is shown
      Then it says per million input tokens, or per million characters for the PII model
      And it says output is included where the list has no output price, and gives the price where it has one

    @unit
    Scenario: A price by input size shows each size's price
      Given a model listed with one price for short calls and another for long ones
      When its card is shown
      Then each price is shown with the input sizes it covers
      And the prices and sizes are the ones in the hosted model list

    @unit
    Scenario: A price not charged yet says when it starts
      Given a listed price that names a later day it is charged from
      When its card is shown before that day
      Then the price names the day it starts and says such a call costs less until then
      And from that day on the card names no start day

    @unit
    Scenario: A model id wraps only after its slash
      Given a card too narrow for its model's id
      Then the id breaks after "langwatch/" and never inside the model's name

    @unit
    Scenario: Judge can be copied like the other models
      Given an administrator of an organization with the models API opens the Models overview
      Then the Judge card has a Copy id button
      And it no longer says it is not available through the API

  Rule: A model id is copied only where the API can be called

    @unit
    Scenario: A model id can be copied only where the API can be called
      Given the organization does not have the models API
      When an administrator opens the Models overview
      Then the cards show no Copy id button

  Rule: The quickstart is one real call

    @unit
    Scenario: The quickstart body is accepted by the Decisions wire
      Given the quickstart request body
      Then the Decisions wire accepts it
      And it names a model that is offered on the gateway

    @unit
    Scenario: The quickstart is shown where the models API is enabled
      Given the organization has the models API and the deployment is LangWatch cloud
      When an administrator opens the Models overview
      Then curl, Python and TypeScript snippets are shown
      And each carries the same body and posts to "/v1/decisions"
      And none calls chat completions
      And the key is read from LANGWATCH_API_KEY
      And a link says it creates an API key in Settings

    @unit
    Scenario: The quickstart says so when the models API is not enabled
      Given the organization does not have the models API
      When an administrator opens the Models overview
      Then no snippet and no API keys link is shown
      And the page says the models API is not enabled for this organization yet

    @unit
    Scenario: The quickstart is not shown off LangWatch cloud
      Given the organization has the models API but the deployment is self-hosted
      When an administrator opens the Models overview
      Then no snippet is shown
      And the page says the models API is available on LangWatch cloud

    @unit
    Scenario: A self-hosted install shows no cloud prices, allowance or spend
      Given the deployment is self-hosted
      When an administrator opens the Models overview
      Then the cards with cloud prices, the free allowance and the month's spend are not shown
      And nothing is read for them
      And the page says the models API is available on LangWatch cloud, that a self-hosted install reaches it through LangWatch Connect, which an Enterprise licence enables and Settings, Connect reports on, and links to the docs
      And it does not tell the admin to switch Connect on, because Connect as a whole has no switch in Settings, Connect

  Rule: The summary strip never invents a figure

    @unit
    Scenario: The free allowance is shown when the organization has one
      Given the organization has 0.62 of its 1.00 USD free allowance left
      When an administrator opens the Models overview
      Then the page says "Free for Instant, Evals and Judge" with 0.62 of 1.00 USD left

    @unit
    Scenario: No allowance shows nothing
      Given the organization has no free allowance
      When an administrator opens the Models overview
      Then no free allowance figure is shown

    @unit
    Scenario: A failed allowance read is left out, not shown as zero
      Given the allowance read fails
      When an administrator opens the Models overview
      Then the figure is left out with one short line
      And the rest of the page is shown

    @unit
    Scenario: Month spend that cannot be read is not zero
      Given the spend read fails
      When an administrator opens the Models overview
      Then "Spent this month" is left out with one short line, not shown as 0

    @unit
    Scenario: A refused read is a missing grant, not a failure to retry
      Given the spend read is refused because the viewer lacks the usage grant
      When an administrator opens the Models overview
      Then the page names the missing grant
      And no "could not be read" line and no Retry is shown
      And the cards are shown

    @unit
    Scenario: A refused allowance read names its own grant
      Given the free allowance read is refused because the viewer lacks the organization grant
      And the spend read succeeds
      When an administrator opens the Models overview
      Then the page names the missing organization grant
      And no "could not be read" line and no Retry is shown
      And the month's spend is shown

    @unit
    Scenario: Both reads refused name every missing grant
      Given both reads are refused for different grants
      When an administrator opens the Models overview
      Then the page names the usage grant and the organization grant

    @unit
    Scenario: Two refusals that name no grant each show their notice
      Given both reads are refused and neither names its grant
      When an administrator opens the Models overview
      Then each read shows its own notice, since they are not known to be the same grant

    @unit
    Scenario: Each Retry says what it retries
      Given both reads fail
      When an administrator opens the Models overview
      Then one Retry is labelled for the spend and the other for the allowance

    @unit
    Scenario: A failed month spend read can be retried in place
      Given the spend read fails
      When an administrator opens the Models overview and picks "Retry" beside the short line
      Then the spend is read again and the figure replaces the line

    @unit
    Scenario: A failed free allowance read can be retried in place
      Given the allowance read fails
      When an administrator opens the Models overview and picks "Retry" beside the short line
      Then the allowance is read again and the figure replaces the line

    @unit
    Scenario: A failed refetch hides the month's old figure
      Given "Spent this month" is shown
      When a later read of the spend fails
      Then the old figure is gone and the short line is shown

    @unit
    Scenario: A member's month spend says it covers their projects
      Given a member who may see only some projects
      When the member opens the Models overview
      Then "Spent this month" is followed by a note that it covers the projects they have access to

  Rule: Nothing is claimed before it is known

    @unit
    Scenario: The quickstart shows a skeleton while the models API flag is unknown
      Given the models API flag has not answered
      When an administrator opens the Models overview
      Then a skeleton is shown in the quickstart, not the snippets and not the not-enabled line

    @unit
    Scenario: With no organization yet the strip shows skeletons, not failures
      Given the organization has not settled
      When an administrator opens the Models overview
      Then the summary strip shows skeletons
      And no "could not be read" line is shown

    @unit
    Scenario: Figures wait until the organization in the address is selected
      Given an address with "?org=" for another organization than the one selected
      When the shell has not selected it yet
      Then the summary strip and the quickstart show skeletons, and nothing is read for the organization left behind
      And the figures are read and shown once it is selected
