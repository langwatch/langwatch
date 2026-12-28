Feature: PII checks have a price of their own and a monthly maximum

  PII checks are the PII evaluator, the PII guardrail and POST /v1/pii. Masking of
  traces is not one of them, and nothing here changes it.

  An organization admin can accept the price for checks alone. It is kept apart from the
  acceptance for the whole organization, which also covers checks, from its own date.
  Billing counts checks from the earlier of the two (pii-redaction-billing.feature).

  Every Cloud organization has one monthly maximum over its checks, at list price and per
  UTC month: 100 USD unless staff set another. At the maximum every check pauses until the
  next month. A paused guardrail is skipped, so the text passes, marked as not checked.
  Usage is added up about once a minute, so the last checks may pass the maximum by a
  little.

  Staff can keep an organization's checks free up to an amount a month. An admin's
  acceptance ends that. Staff can also charge them without an admin's yes, for an
  organization that agreed with LangWatch outside the product: the record then holds the date
  and no user, and billing counts from that date. The cost of free checks counts towards what LangWatch pays for the organization's
  PII model in a month, which its traces share. Self-hosted has no price and no maximum. ADR-201 decision 15.

  Rule: An admin accepts the price for checks alone

    @integration
    Scenario: Accepting the price for checks leaves traces as they were
      Given an organization on a paid plan with no accepted price
      When an organization admin accepts the price for checks
      Then its terms are charged by checks_price from that moment
      And its PII evaluator, guardrail and /v1/pii call run priced
      And its traces are not priced

    @integration
    Scenario: The price for checks is accepted for an organization whose traces LangWatch pays for
      Given a financed organization on a paid plan
      When an organization admin accepts the price for checks
      Then its checks are priced and its traces stay unpriced

    @integration
    Scenario: The acceptance for checks is kept once
      Given an organization whose admin accepted the price for checks
      When another admin accepts it later
      Then the first moment and admin are kept

    @integration
    Scenario: An acceptance for the whole organization covers checks
      Given an organization whose admin accepted the price for the whole organization
      When its terms are read
      Then they are charged by organization_price from that date

    @integration
    Scenario: Only an organization admin accepts the price for checks
      Given an organization, with the price accepted or not
      When an API key, or a member who does not manage it, accepts the price for checks
      Then it is refused with pii_checks_price_admin_only and nothing is saved

    @integration
    Scenario: An acceptance that was saved is never answered as refused
      Given an organization whose terms cannot be read once its acceptance is saved
      When an organization admin accepts the price for checks
      Then it is answered as accepted

    @integration
    Scenario: The free plan cannot accept the price for checks
      Given an organization on the free plan
      When an organization admin accepts the price for checks
      Then it is refused with pii_model_plan_required and nothing is saved

    @integration
    Scenario: An acceptance no bill can charge is refused
      Given an organization billing cannot charge, or whose bill cannot be read
      When an organization admin accepts the price for checks
      Then it is refused with pii_financing_not_chargeable, or hosted_service_unavailable
      And nothing is saved

  Rule: Checks pause at the monthly maximum

    @integration
    Scenario: Every check pauses at the maximum
      Given an organization whose checks reached 100 USD this month
      When it runs a PII evaluator, a PII guardrail and a /v1/pii call
      Then the evaluator and the guardrail are not paid, with the reason monthly_maximum_reached
      And the API call answers 402 pii_checks_not_paid with that reason
      And the model is not called and nothing is priced

    @unit
    Scenario: A gateway guardrail lets the call through at the maximum, and says so
      Given an AI Gateway guardrail on PII detection, on fail closed or on fail open
      When its check is skipped because the maximum is reached
      Then the call goes through
      And the answer names the guardrail and why the text was not checked

    @integration
    Scenario: Every kind of check counts towards the maximum
      Given an organization whose maximum is the price of one check
      When it runs a PII evaluator, a PII guardrail, or a /v1/pii call
      Then that one check reaches the maximum, and the next check does not run

    @integration
    Scenario: A repeated check counts again
      Given an evaluator whose text was checked a moment ago
      When the same text is checked again and answered from the earlier answer
      Then both checks count towards the maximum, as both are billed

    @integration
    Scenario: The maximum holds whoever pays
      Given an organization at its maximum that accepted no price, or whose traces LangWatch pays for
      When it runs a PII evaluator, or a paid-only /v1/pii call
      Then it does not run

    @integration
    Scenario: Traces do not count and do not pause
      Given an organization whose traces alone used 100 USD this month
      When it runs a PII evaluator
      Then it runs

    @integration
    Scenario: Checks run again in the next month
      Given an organization whose checks paused in December
      When January starts in UTC
      Then its PII evaluator runs

    @integration
    Scenario: A use read across the turn of the month belongs to the month it was asked for
      Given an organization whose December checks reached the maximum
      When its use is asked for in December and read in January
      Then the pause it is told of ends on 1 January, and names December

    @integration
    Scenario: Checks with an accepted price do not depend on who pays for traces
      Given an organization whose traces LangWatch pays for and whose admin accepted the price for checks
      When the use of its traces cannot be read
      Then its PII evaluator runs priced

    @integration
    Scenario: A check runs when this month's use cannot be read
      Given an organization whose use, or whose terms, cannot be read
      When it runs a PII evaluator
      Then it runs, and no maximum pauses it

    @integration
    Scenario: Terms that cannot be read are refused by name
      Given an organization whose acceptances cannot be read
      When a page or another module asks for the terms of its PII checks
      Then it fails with "pii_check_terms_unread", which says to try again

    @integration
    Scenario: Checks that may be free run at no price when their terms cannot be read
      Given an organization whose checks staff keep free, or whose admin accepted the price for checks alone
      And its terms cannot be read
      When it runs a PII guardrail and a /v1/pii call
      Then both are answered at price zero, also where checks need a payer

    @integration
    Scenario: Self-hosted has no maximum
      Given a self-hosted install with an Enterprise licence
      When its terms are read or an acceptance is given
      Then they are licensed, with no maximum, and nothing is saved

    @unit
    Scenario: A paused guardrail lets the text pass, marked as not checked
      Given an organization at its maximum
      When a PII guardrail runs
      Then the evaluation is skipped with the reason pii_monthly_maximum_reached
      And its details say the text was not checked

  Rule: Staff set the terms of an organization's checks

    @integration
    Scenario: Checks kept free run at no price up to their amount
      Given staff keep an organization's checks free up to 2.35 USD a month
      When it runs a PII evaluator and a /v1/pii call
      Then each is answered at price zero, on any plan and with no accepted price
      And at 2.35 USD they pause

    @integration
    Scenario: An acceptance ends the free checks
      Given an organization whose checks staff keep free up to 2.35 USD
      When an organization admin accepts the price for checks
      Then its checks are priced, with the 100 USD maximum
      And keeping them free again is refused with pii_checks_price_already_accepted

    @integration
    Scenario: Staff change the maximum
      Given an organization paused at 100 USD
      When staff set its maximum to 250 USD
      Then its checks run again
      And taking the terms away brings 100 USD back

    @integration
    Scenario: Staff charge the checks of an organization whose admins accepted nothing
      Given an organization on a paid plan with no accepted price
      When staff charge its checks, with a maximum or without one
      Then its terms are charged by staff from that moment, with that maximum or 100 USD
      And its checks are priced from then on, and may stay switched on
      And charging it again, or changing the maximum, keeps the first moment

    @integration
    Scenario: Staff cannot charge checks nobody could bill
      Given an organization on the free plan, or one billing cannot charge or read
      When staff charge its checks
      Then it is refused with pii_model_plan_required, pii_financing_not_chargeable or hosted_service_unavailable
      And its terms stay as they were
      And LangWatch's team is not told that an admin's acceptance was refused

    @integration
    Scenario: A change of who pays that stops halfway leaves whole terms
      Given an organization whose checks staff keep free, or charge with a maximum
      When staff change one into the other, and a write fails before the change is complete
      Then the call fails, and the terms and the amount are the ones before or the ones asked for
      And the same call again completes the change

    @integration
    Scenario: A charge that started is answered, not failed
      Given staff charge an organization's checks and the charge is recorded
      When clearing an earlier free amount fails, or the terms cannot be read back
      Then the call answers that staff charge its checks from that moment, with the maximum they set

    @integration
    Scenario: Staff take their charge away
      Given an organization whose checks staff charge
      When staff set its terms to none, or keep its checks free
      Then its checks are no longer charged
      And a later charge starts from its own moment, never from the first one's
      And in the same month it bills only use that passes what was already sent

    @integration
    Scenario: An admin's yes takes a staff charge over
      Given an organization whose checks staff charge
      When an organization admin accepts the price for checks, or for the whole organization
      Then its terms are charged from the moment staff set, by checks_price for the first
      And staff can no longer take the charge away or keep its checks free

    @integration
    Scenario: A staff charge adds nothing to an admin's yes
      Given an organization whose admin accepted a price
      When staff charge its checks with a maximum
      Then only the maximum changes

    @integration
    Scenario: A charge LangWatch set is recorded without a user, and an admin's yes takes it over
      Given a charge for checks recorded with a date and no user
      When it is recorded again, taken away, or accepted by an admin
      Then the first date stays, the date goes, or the date stays and names the admin
      And a charge is not taken away once it names an admin, or an admin accepted the price for the whole organization

  Rule: Admins and LangWatch hear before and at the maximum

    @integration
    Scenario: One warning at 80 percent and one message at the maximum
      Given an organization whose checks pass 80 percent of the maximum, then the maximum
      When its checks keep running, then pause
      Then a warning, then a pause fact are recorded for its admins, once each that month
      And LangWatch's team gets the same two notices
      And each notice says whether a guardrail ran this month

    @integration
    Scenario: A notice that could not be sent is tried again
      Given an organization past 80 percent whose team notice fails to send
      When its next check runs a minute later
      Then the notice is sent

    @integration
    Scenario: A new maximum has warnings of its own
      Given an organization that was warned at 80 percent of 100 USD
      When staff set its maximum to 250 USD and it passes 80 percent of that
      Then it is warned again

    @integration
    Scenario: The price for the whole organization gives the maximum notices of its own
      Given an organization told that its checks paused at the amount staff keep free
      When an organization admin accepts the price for the whole organization, alone or with a rule
      Then it is warned at 80 USD and told at 100 USD in the same month
      And accepting the price again repeats no notice

    @integration
    Scenario: A price accepted at the same maximum gives notices of its own
      Given an organization warned at 80 percent of the 100 USD staff keep free
      When an organization admin accepts the price
      Then its admins and LangWatch's team are warned again, now that it pays

  Rule: What a price of its own asks before a PII check stays switched on

    @integration
    Scenario: Whether a project's PII checks may stay on
      Given organizations that accepted either price, are charged by staff, are kept free, or none of these
      When it is asked whether their checks may stay on
      Then it is yes for either price, a staff charge and kept free, and no otherwise
      And terms that cannot be read are an error, never a no
