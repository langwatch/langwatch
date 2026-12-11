@lwql @authz
Feature: The gateway spend datasets are scoped to the viewer's own personal keys

  As a member reading gateway spend through LangWatchQL
  I want the gateway spend datasets to show shared keys' spend and my own personal keys' spend
  So that analytics agrees with what the Gateway screens show me

  gateway_request_spend, gateway_budget_ledger and gateway_budget_totals hold every key's usage,
  and ClickHouse holds no key owner. So before a run reads one of them, analytics asks the
  gateway, through its API, which keys and budgets are personal to someone other than the reader:
  the same rule the Gateway screens and the PostgreSQL views apply, a mark or a principal on the
  key, or an unmarked key whose creator's account is gone. The run's rewrite then leaves those
  keys out of the request spend and the ledger, and those budgets out of the ledger and the
  totals, the same way member windows narrow an aggregate. A GROUP budget's ledger rows and totals
  are kept per member, so the rows of every member other than the reader are left out too: the
  filter keeps only the reader's own buckets. The hidden ids and the reader are bound as
  parameters, never written into the statement, so a large organization's lists do not grow the
  statement. A reader holding virtualKeys:viewOtherPersonal at the organization gets no filter.
  A run with no person behind it, such as a project credential's, reads only shared keys' spend.
  If the gateway cannot answer, the run is refused; it never reads the datasets unfiltered.
  Budget totals of a shared budget still sum every key charged to it, personal keys included.
  See modules/gateway/specs/gateway-budget-service.feature for the rule itself.

  Background:
    Given a project whose gateway spend ran through a shared key, ana's personal key and ben's personal key
    And a shared budget charged by all three, and a budget on each personal key

  @integration
  Scenario: A member reads shared-key gateway spend but not another member's personal-key spend
    When carl, a member with no personal key, reads gateway_request_spend, gateway_budget_ledger and gateway_budget_totals
    Then he reads the shared key's requests, its ledger rows and the shared budget's totals
    And none of ana's or ben's personal-key requests, ledger rows or budget totals
    And the gateway is asked as carl, at the project's organization

  @integration
  Scenario: A personal key's owner reads their own personal-key gateway spend
    When ana reads each of the three datasets
    Then she reads her own key's requests, ledger rows and budget totals beside the shared ones
    And none of ben's

  @integration
  Scenario: A member holding virtualKeys:viewOtherPersonal at the organization reads all gateway spend
    When dora, who holds virtualKeys:viewOtherPersonal at the organization, reads each of the three datasets
    Then she reads every request, ledger row and budget total

  @unit @integration
  Scenario: A run with no person behind it reads only shared-key gateway spend
    When an API key acting for no user, without virtualKeys:viewOtherPersonal, reads each of the three datasets
    Then it reads the shared key's requests, its ledger rows and the shared budget's totals
    And none of ana's or ben's personal-key requests, ledger rows or budget totals
    And the gateway is asked as that key, acting for no one

  @integration
  Scenario: An API key acting for no user that holds virtualKeys:viewOtherPersonal reads all gateway spend
    When an API key acting for no user, holding virtualKeys:viewOtherPersonal at the organization, reads each of the three datasets
    Then it reads every request, ledger row and budget total, ana's and ben's personal-key spend included
    And every member's GROUP bucket
    And the gateway is asked as that key, acting for no one

  @unit @integration
  Scenario: A failed lookup of whose keys are personal refuses the run
    Given the gateway, or the read of a project's organization, cannot answer
    When a member reads any of the three datasets
    Then the run is refused as lwql_unavailable, retryable, and nothing is read
    And a run with no gateway bound to ask is refused the same way

  @unit
  Scenario: Each gateway spend dataset leaves out the hidden keys or budgets it names
    Given the gateway hides some keys and some budgets from the reader
    Then gateway_request_spend leaves out the hidden keys
    And gateway_budget_ledger leaves out the hidden keys and the hidden budgets
    And gateway_budget_totals leaves out the hidden budgets
    And every reference to a dataset is filtered, beside an aggregate's member window when there is one
    And a WITH named like a filtered dataset, or FINAL on one, is refused
    And with nothing hidden, the statement runs as written

  @unit
  Scenario: A run reading no gateway spend dataset asks nothing
    When a run reads none of the three datasets
    Then the gateway is not asked and no filter is added

  @unit
  Scenario: A run reads gateway spend as its member, its API key, or no one
    When a member runs a statement reading gateway spend
    Then the gateway is asked as that member
    When an API key runs one
    Then it is asked as that key, acting for its user if it has one
    When a run names no reader
    Then it is asked as a project key, which is no one

  @unit
  Scenario: An aggregate keeps its reader only when every project names the same one
    Given a run over several projects
    When every project's protections name the same reader
    Then the run reads gateway spend as that reader
    When they name different readers, or one names none
    Then the run reads it as no one

  @unit
  Scenario: The hidden lists are bound as parameters the caller cannot claim
    Given the gateway hides some keys and budgets, and other members' GROUP buckets, from the reader
    Then each filter reads its value from {lwql_hidden_keys:Array(String)}, {lwql_hidden_budgets:Array(String)} or {lwql_reader_user:String}
    And no hidden id or user id is written into the statement
    And the main run, each pass and the completeness read bind them, in the request body rather than its URL, while the statement fits a multipart field (see "A large bound statement still runs")
    And a statement declaring or assigning one of those names, by SET param_…, an alias or a WITH name, is refused as lwql_reserved_parameter_supplied
    And a placeholder is found in the parsed statement, so aliases spelt like comment marks around it hide nothing
    And a double-quoted alias or WITH name spelt with escapes, such as "lwql\x5fhidden_keys", is refused the same way
    And so is a request supplying one

  @unit @integration
  Scenario: A parameter name the request body cannot carry is refused at the door
    When a caller supplies a parameter whose name holds anything but letters, digits and underscores
    Then the request is refused as validation_error, saying which characters a name may hold
    And nothing is sent to the database

  @unit @integration
  Scenario: A large bound statement still runs
    Given bound values travel in a multipart body, where ClickHouse holds each field to 128 KiB
    And the statement's field also carries the FORMAT clause the driver appends to it
    When a statement binding values fits that field with room for the FORMAT clause
    Then its values are sent in the body, never in the URL
    When a statement binding values is larger than that
    Then it still runs, the statement in the plain body and its values on the URL
    When a single bound value is larger than a field
    Then it stays in the body, since ClickHouse caps each URL field at the same 128 KiB

  @unit @integration
  Scenario: A GROUP budget's per-member rows show only the reader's own
    Given a GROUP budget charged by ana's and ben's requests, each kept in its own member bucket
    And charged for erin, a member holding no key, in her own bucket
    When carl reads gateway_budget_ledger or gateway_budget_totals
    Then he reads no member's bucket, erin's included, though no hidden list names her
    When ana reads them
    Then she reads her own bucket and not ben's
    When dora, who holds virtualKeys:viewOtherPersonal at the organization, reads them
    Then she reads every member's bucket
    And a bucket whose id names no member is read only by her, never by a member or a key without the permission

  @unit @integration
  Scenario: A pass over gateway spend reads only what the run may see
    When carl pages gateway_request_spend
    Then the page holds only the shared key's requests
    And a pass is refused as lwql_unavailable when the gateway cannot answer

  @integration
  Scenario: A shared budget's total sums every key charged to it
    Given ana's personal key charged the shared budget
    When carl reads gateway_budget_totals
    Then the shared budget's total still includes ana's spend
    And carl reads none of ana's ledger rows on it

  @unit
  Scenario: A reader who sees every key's spend gets no filter
    Given the gateway hides nothing from the reader, as for the system or a holder of virtualKeys:viewOtherPersonal
    Then no dataset is filtered and no list is bound
    And the statement runs as written

  @unit
  Scenario: A view named as the right-hand side of IN is refused
    When a statement names a view, such as gateway_request_spend, bare on the right of IN
    Then it is refused as UNSUPPORTED_SYNTAX, saying to read the view through a subquery
    And no filter or permission check could be skipped by reading it that way
    And a WITH subquery's name, a subquery or a list on the right of IN is still accepted

  @unit
  Scenario: A WITH expression named like a column a filter reads is refused
    Given a run whose gateway spend datasets are filtered
    When the statement names a WITH expression like a column a filter reads, such as VirtualKeyId or ScopeId
    Then it is refused as lwql_view_shadowed, saying the name repeats a column the read's row filter checks, since it would stand in for that column in every subquery
    And a WITH expression named like any other word, such as a function a filter calls, is kept
    And so is one named like a column only another dataset's filter reads, or one on a read no filter narrows
    And every filter and member window names each column its predicate reads, so none is missed
