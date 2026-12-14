Feature: LangWatch Models usage
  As someone who pays for LangWatch's own judge, eval and PII models
  I want to see what they cost me and how often they ran
  So that the figure matches my invoice and I know where it came from

  The page reads the spend ledger: confirmed rows of the Instant Evals judge and the PII
  model, each request at its latest version, in whole UTC days. It counts the same rows and
  sums the same column as billing, so for an administrator and a calendar month the two
  sums are equal to the nano-USD. The invoice can still be lower: free usage and usage from
  before billing started are not invoiced.

  Rule: The figures are billing's own

    @unit
    Scenario: The total equals the sum billing makes over the same rows
      Given confirmed Instant and PII rows in two projects of one organization
      When the organization's administrator reads a calendar month
      Then the total equals the sum of both request types billing reads over the same window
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
    Scenario: A member with no readable project is refused
      Given an organization with projects and a member who may view none of them
      When the member reads the usage
      Then the read is refused with the permission error and is not an empty page

    @unit
    Scenario: An organization without projects reads empty
      Given an organization with no projects
      When the usage is read
      Then the total is zero and every table is empty

  Rule: The read has limits and an honest absence

    @unit
    Scenario: A deployment without a ledger says so
      Given a deployment with no spend ledger
      When the usage is read
      Then the answer is unavailable and carries no zero

    @unit
    Scenario: The window is whole UTC days, in order, and at most 400 of them
      Given a window with an invalid day, an inverted order or more than 400 days
      When the input is checked
      Then it is refused
      And a window of exactly 400 days is accepted
