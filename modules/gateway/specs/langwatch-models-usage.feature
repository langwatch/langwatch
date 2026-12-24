Feature: LangWatch Models usage
  As someone who pays for LangWatch's own judge, eval and PII models
  I want to see what they cost me and how often they ran
  So that the figure matches my invoice and I know where it came from

  The page reads the spend ledger: confirmed rows of the Instant Evals judge, the PII model
  and API calls to LangWatch models, paid from credits or invoiced, each request at its latest
  version, in whole UTC days. It counts the same rows and sums the same column as billing, so
  for an administrator and a calendar month the two sums are equal to the nano-USD. The invoice
  can still be lower: free usage, usage paid from prepaid credits and usage from before billing
  started are not invoiced.

  Rule: The figures are billing's own

    @unit
    Scenario: The total equals the sum billing makes over the same rows
      Given confirmed Instant, PII and credit-paid model rows in two projects of one organization
      When the organization's administrator reads a calendar month
      Then the total equals the sum of every request type billing reads over the same window
      And the by-day rows, the by-model rows and the by-project rows each add up to the total

    @unit
    Scenario: A call is a request, not a row
      Given one row of a run that made 50 requests and one row of a single search
      When the usage is read
      Then the calls are 51

    @unit
    Scenario: A PII row is one call and its volume is characters
      Given a PII row that masked 96100 characters
      When the usage is read
      Then the model shows one call and a volume of 96100 characters

    @unit
    Scenario: Every ledger name, before and after the rename, is one public model
      Given rows written under the old and the new ledger names of each model
      When the usage is read
      Then each model appears once under its public id
      And the ledger's evals-preview with a dash is Instant and the public evals-preview with a slash is Evals

    @unit
    Scenario: A model the map does not know keeps the totals whole
      Given a row under a ledger name the map does not know
      When the usage is read
      Then it is its own row under its own name
      And the by-model rows still add up to the total

  Rule: Only what is charged is counted

    @unit
    Scenario: A call paid from credits is counted
      Given a confirmed LangWatch models call paid from the organization's credits
      When the usage is read
      Then it is counted under its project and model, at the cost it was charged

    @unit
    Scenario: Rows that are not charged are left out
      Given an unconfirmed row, a row of the customer's own decision model and a row of another organization
      When the usage is read
      Then none of them is in the total

    @unit
    Scenario: Our own cost never reaches the answer
      Given a row whose metadata carries our own cost
      When the usage is read
      Then no field of the answer holds that cost

  Rule: Who sees which projects

    @unit
    Scenario: An organization admin sees every project
      Given an organization with two projects and an administrator who holds no project grant
      When the administrator reads the usage
      Then both projects are in the read and the coverage is the organization

    @unit
    Scenario: A member sees only the projects they may view usage of
      Given a member who may view usage of one of two projects
      When the member reads the usage
      Then only that project is in the read and the coverage is the visible projects

    @unit
    Scenario: A disabled administrator reads only the projects they hold a grant on
      Given an administrator whose membership is disabled and who may view usage of one of two projects
      When they read the usage
      Then only that project is in the read, and with no grant the read is refused

    @unit
    Scenario: A member with no readable project is refused
      Given an organization with projects and a member who may view none of them
      When the member reads the usage
      Then the read is refused with the permission error and is not an empty page

    @unit
    Scenario: A person outside the organization is refused whatever its projects
      Given an organization with no projects and a person who is no member of it
      When the person reads the usage
      Then the read is refused with the permission error

    @unit
    Scenario: A disabled seat is refused in an organization without projects
      Given an organization with no projects and a person whose membership is disabled and who holds no grant
      When the person reads the usage
      Then the read is refused with the permission error

    @unit
    Scenario: With the release flag off the read answers not found
      Given the organization has no release of the Models product
      When an administrator or a member with access reads the usage
      Then the read answers not found, and a person with no access still gets the permission refusal

    @unit
    Scenario: An organization without projects reads empty
      Given an organization with no projects
      When the usage is read
      Then the total is zero and every table is empty

  Rule: The read has limits

    @unit
    Scenario: The window is whole UTC days, in order, and at most 400 of them
      Given a window with an invalid day, an inverted order or more than 400 days
      When the input is checked
      Then it is refused
      And a window of exactly 400 days is accepted

  Rule: The page shows every state of the read

    @unit
    Scenario: Usage is shown by model, by project and by day
      Given the organization has usage in the last 30 days
      When an administrator opens Models usage
      Then the spend and the number of calls are shown
      And the daily chart is stacked by model
      And the By model table gives calls, volume and USD for each model
      And the By project table gives calls and USD for each project

    @unit
    Scenario: The By model table keeps USD in view on a narrow screen
      Given the organization has usage in the last 30 days
      When an administrator opens Models usage
      Then the By model table has the columns Model, Calls and USD
      And each model's volume sits under its name

    @unit
    Scenario: A refused read says the grant is missing, without the range chips
      Given the usage read is refused because the viewer lacks the usage grant
      When an administrator opens Models usage
      Then the page names the missing grant and offers no Retry
      And the range chips are not shown

    @unit
    Scenario: A self-hosted install shows the cloud-only line and reads no usage
      Given the deployment is self-hosted
      When an administrator opens Models usage
      Then the page says the models API is available on LangWatch cloud
      And no usage is read and no range chips are shown

    @unit
    Scenario: A period with no usage says so
      Given the organization has no usage in the period
      When an administrator opens Models usage
      Then the page says "No usage in this period"

    @unit
    Scenario: A failed read can be retried
      Given the usage read fails
      When an administrator opens Models usage
      Then the page says the usage could not be loaded and offers a retry
      And retrying reads it again

    @unit
    Scenario: With no organization yet the page shows skeletons, not an empty or failed state
      Given the organization has not settled
      When an administrator opens Models usage
      Then skeletons are shown
      And neither "No usage in this period" nor a failure is shown

    @unit
    Scenario: Usage waits until the organization in the address is selected
      Given an address with "?org=" for another organization than the one selected
      When the shell has not selected it yet
      Then skeletons are shown, and nothing is read for the organization left behind
      And its usage is read and shown once it is selected

    @unit
    Scenario: While the read is on its way the page shows skeletons
      Given the usage read has not answered
      When an administrator opens Models usage
      Then skeletons are shown and no figure is

  Rule: The range is whole UTC days kept in the address

    @unit
    Scenario: The default range is the last 30 days
      When an administrator opens Models usage with no range in the address
      Then the last 30 days are read, ending today

    @unit
    Scenario: A range is whole UTC days with today the last
      Given it is the 14th of the month in UTC
      Then "Last 7 days" runs from the 8th to the 14th
      And "This month" runs from the 1st to the 14th

    @unit
    Scenario: Changing the range reads that window and keeps it in the address
      When an administrator picks "Last 7 days"
      Then the address names the range
      And the usage for those 7 days is read

    @unit
    Scenario: Changing the range keeps the organization still to be applied
      Given the address names an organization the shell has yet to select
      When an administrator picks "Last 7 days"
      Then the address keeps the organization and its other parameters and names the range
      And no figure of the organization left behind is shown

    @unit
    Scenario: A range the address does not know reads as the default
      When an administrator opens Models usage with an unknown range in the address
      Then the last 30 days are read

  Rule: The chart tells the truth about days and models

    @unit
    Scenario: A day with no usage is a gap, not a zero
      Given the organization had usage on two days of the last 7
      Then the chart has a place for each of the 7 days
      And the days without usage carry no figure

    @unit
    Scenario: Every axis label is shown whole, whatever the size of the spend
      Given a spend of a few millionths of a dollar a day, or of thousands
      Then the axis is as wide as its longest label and the labels have the size asked for
      And the unit is named once, above the chart, and not on the axis

    @unit
    Scenario: A spend below the shown precision does not read as zero
      Given a spend of 0.0000001 USD
      Then it is shown as "< 0.000001 USD"

    @unit
    Scenario: Rows under a dollar keep enough digits to add up to the total
      Given by-model rows of 0.0449, 0.0149 and 0.0149 USD with a total of 0.0747 USD
      Then they are shown as "0.0449 USD", "0.0149 USD" and "0.0149 USD" and the total as "0.0747 USD"
      And an amount from a dollar up is shown to two decimals
      And rows add up to the total to the digits shown, within rounding: the total is the exact sum, not the sum of the rounded rows
      And rows of 0.5 and 0.504 USD are shown as "0.50 USD" and "0.504 USD" and their total of 1.004 USD as "1.00 USD"

    @unit
    Scenario: A model keeps one colour on the cards, the chart and the legend
      Given a hosted model
      Then its card icon, its bars and its legend entry use one chart colour

    @unit
    Scenario: The chart has a text summary for assistive technology
      Given the organization has usage in the period
      Then the chart carries a text summary of spend by model

  Rule: The page is honest about what it shows

    @unit
    Scenario: The footnote says days are UTC and what the invoice counts
      Given the organization has usage in the period
      Then the footnote says days are in UTC
      And it says free usage, usage paid from prepaid credits and usage from before billing started are not invoiced

    @unit
    Scenario: A member is told they see their own projects
      Given the read covers only the projects the member may view
      Then the footnote says they see the projects they have access to
