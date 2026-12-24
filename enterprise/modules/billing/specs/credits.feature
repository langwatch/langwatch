Feature: Prepaid credits are bought once and spent first

  Any organisation may buy one-off prepaid credits. Each billable Strict PII check is paid from
  credits first, then by the monthly bill for usage-billed organisations, else the organisation
  drops to the basic check. ADR-250 (dev/docs/adr/250-prepaid-credits-are-spent-first.md).

  Amounts are whole US cents on a purchase and nano-USD in allocation (1 cent = 10,000,000
  nano-USD). The release flag release_strict_credits is off by default; off, Strict routing is as
  before, but credit already bought still pays the bill (ADR-250 decision 17). Credits are sold
  while it or release_model_credits is on (ADR-252); with both off, nothing is sold.

  Rule: Buying credits opens a one-off checkout

    @integration
    Scenario: An owner buys credits through a one-off checkout
      Given the release flag is on for an organisation on LangWatch Cloud
      And a member who may manage the subscription
      When they buy $25 of credits
      Then a one-off Stripe checkout for $25 is opened with an invoice for the receipt
      And the answer is the checkout's address

    @unit
    Scenario: A paid checkout comes back naming its checkout session
      When a credits checkout's return addresses are worked out
      Then the paid address names the checkout session Stripe fills in
      And the cancelled address names none

    @unit
    Scenario: A euro buyer pays as many euros as dollars of credits
      Given an organisation whose Plan & billing currency is EUR
      When the charge for $25 of credits is worked out
      Then it is 2500 euro cents, so €25 + VAT buys $25 of credits

    @unit
    Scenario: A dollar buyer is charged the dollar amount
      When the charge for $10 of credits is worked out in USD
      Then it is 1000 cents

    @unit
    Scenario: A purchase below $10 is refused by name
      When a member tries to buy $9.99 of credits
      Then it is refused with credit_amount_below_minimum
      And no checkout is opened

    @unit
    Scenario: A purchase above $5,000 is refused by name
      When a member tries to buy $5,000.01 of credits
      Then it is refused with credit_amount_above_maximum
      And no checkout is opened

    @unit
    Scenario: Buying is refused while credits are unavailable
      Given both release flags are off for the organisation, or the install is not LangWatch Cloud
      When a member tries to buy credits
      Then it is refused with credits_unavailable

    @unit
    Scenario: The Credits box reads the release flag billing reads before a purchase
      Given the release flag is on for one organisation and off for another
      When each reads its Credits box
      Then the first sees credits available and the second does not

    @unit
    Scenario: A failed release flag read keeps credits unavailable
      Given the release flag cannot be read
      When billing asks whether credits are released for an organisation
      Then the answer is not released, so no purchase opens and the box shows unavailable

    @unit
    Scenario: Billing reads the release flag through a binding, not a peer
      When billing's live channels are built
      Then the release flags are bound to feature-flag's API
      And billing names no feature-flag peer

    @unit
    Scenario: Buying needs subscription:manage
      Given a member who may view the organisation but not manage its subscription
      When they try to buy credits
      Then the request is refused before anything runs

    @unit
    Scenario: Reading the credits summary needs organization:view
      Given a member who may view the organisation
      When they read the credits summary
      Then they see the balance, the payer and the purchases

  Rule: One email when credits run out

    @unit
    Scenario: The credits ran out email says Strict is back on the basic check and links to Add credits
      When the credits ran out email is rendered for an organisation
      Then it says the organisation has no prepaid credits left, without saying they were used, as they may have expired or been stopped
      And it says Strict PII checks are back on the basic check and nothing is charged
      And it links to Plan & billing to add credits

    @unit
    Scenario: An organisation whose credits ran out is emailed once
      Given the release flag is on for an organisation with no monthly plan
      And its purchases are used up, so nobody pays
      When Strict routing tells billing nobody pays, twice
      Then its admins and Billing members get one credits ran out email
      And the newest purchase is stamped as noticed

    @unit
    Scenario: Reading who pays sends no email
      Given an organisation with no monthly plan whose purchases are used up
      When billing only answers who pays, as a staff usage page does
      Then no credits ran out email is sent

    @unit
    Scenario: A new purchase that runs out is emailed again
      Given an organisation was emailed when its first purchase ran out
      When it buys credits again and they run out too, and routing tells billing
      Then it gets one more credits ran out email

    @unit
    Scenario: No credits ran out email goes where the bill pays or nothing was bought
      Given an organisation on a monthly plan whose credits are used up, or one that never bought
      When Strict routing tells billing nobody pays
      Then no credits ran out email is sent

  Rule: A paid checkout is recorded once, at our own clock

    @integration
    Scenario: The paid checkout webhook records one purchase
      Given a one-off credits checkout that was paid
      When Stripe delivers checkout.session.completed
      Then one purchase is recorded for the organisation with its amount and charge

    @integration
    Scenario: A replayed webhook records nothing new
      Given a purchase already recorded for a checkout session
      When Stripe delivers the same checkout.session.completed again
      Then there is still one purchase for that session

    @unit
    Scenario: A purchase counts from when we record it, not from Stripe's event time
      Given Stripe's event says the checkout was paid at 10:00
      And our webhook records it at 10:05
      Then the purchase starts at 10:05

    @unit
    Scenario: A paid checkout whose standing cannot be read records no credit
      Given a paid credits checkout
      And Stripe cannot say whether its payment was refunded or disputed
      When the paid checkout is delivered
      Then no purchase is recorded and the webhook answers an error, so Stripe delivers it again

    @unit
    Scenario: A declined or failed credits payment records nothing and tells ops
      Given a credits checkout whose card is declined, short of funds, or whose delayed payment fails
      When Stripe delivers payment_intent.payment_failed or checkout.session.async_payment_failed
      Then no purchase is recorded
      And ops are told in Slack with Stripe's reason

    @unit
    Scenario: A delayed payment that fails after checkout emails the buyer and billing managers once
      Given Ana bought credits with a delayed bank payment, for an organisation with an admin and a Billing member
      When the bank payment fails days later and Stripe delivers checkout.session.async_payment_failed, twice
      Then Ana, the admin and the Billing member each get one email, each address once
      And it names the amount, says the payment did not go through and no credits were added
      And it links to the page with Add credits
      And no purchase is recorded

    @unit
    Scenario: A card declined at checkout sends no email
      Given a credits checkout whose card is declined while the buyer is still on the checkout page
      When Stripe delivers payment_intent.payment_failed
      Then no email is sent, as the checkout page already shows Stripe's reason
      And ops are still told in Slack

    @unit
    Scenario: The failed credits payment email names the amount and links to Add credits
      When the failed credits payment email is rendered
      Then it says the payment of the amount for the organisation's prepaid credits did not go through
      And it says no credits were added and asks to try again, with a link to Add credits

    @unit
    Scenario: An unknown Stripe event changes nothing
      Given a recorded purchase
      When Stripe delivers an event type billing does not handle
      Then the webhook answers ok and the purchase and its alerts are unchanged

    @unit
    Scenario: Ops hear of every credits payment event in Slack
      Given SLACK_CHANNEL_SUBSCRIPTIONS is configured
      When a purchase is recorded, a payment fails, a dispute opens, is won or lost, a payment is refunded, or Stripe took another amount
      Then one alert per change goes to the subscriptions channel, naming the organisation, the amount and the Stripe payment
      And a replayed delivery that changes nothing posts nothing new
      And a failed post never fails the webhook

    @unit
    Scenario Outline: A purchase lasts 12 calendar months
      Given a purchase recorded on <purchased>
      Then it expires on <expires>, <days> days later

      Examples:
        | purchased  | expires    | days |
        | 2026-01-15 | 2027-01-15 | 365  |
        | 2027-03-01 | 2028-03-01 | 366  |

  Rule: A dispute stops a purchase from paying

    @unit
    Scenario: A dispute removes a purchase's remaining credit
      Given a $10 purchase with $6 left
      When its payment is disputed
      Then the purchase pays for nothing from the dispute on
      And the balance drops by $6

    @unit
    Scenario: A dispute we win restores the credit from then on
      Given a purchase disputed on the 5th
      When the dispute is closed as won on the 9th
      Then spend from the 9th may be paid from it again
      And spend between the 5th and the 9th is not paid from it

    @unit
    Scenario: A chargeback after a refund is still recorded and told to ops
      Given a purchase Stripe refunded
      When a chargeback opens on its payment
      Then the dispute is recorded and ops hear of it in Slack
      And the purchase stays refunded and pays for nothing
      And a later win of that dispute changes nothing

    @unit
    Scenario: A dispute won before its opening event is seen keeps the credit paying
      Given a recorded purchase
      When Stripe delivers charge.dispute.closed as won before charge.dispute.created
      Then the purchase is stamped disputed and kept at the same moment
      And the later charge.dispute.created stops nothing

    @unit
    Scenario: A second chargeback after a won dispute stops the purchase again
      Given a purchase disputed on the 5th and won on the 9th
      When Stripe charges the same payment back again on the 20th with a new dispute
      Then the purchase pays for nothing from the 20th
      And spend between the 9th and the 20th stays paid from it
      And spend before the 5th stays paid from it

    @unit
    Scenario: A second dispute we win restores the credit from its win
      Given a purchase whose first dispute was won and whose second opened on the 20th
      When the second dispute is closed as won on the 25th
      Then spend from the 25th may be paid from it again
      And spend between the 20th and the 25th is not paid from it

    @unit
    Scenario: Each dispute is stamped once, whatever Stripe sends again
      Given a purchase whose first dispute was won and whose second is open
      When either dispute's opening, escalation, win or loss is delivered again
      Then no time on the purchase moves
      And ops hear of nothing new, except a loss, which posts on each delivery as before

    @unit
    Scenario: A second dispute won before its opening is seen stops nothing
      Given a purchase whose first dispute was won
      When Stripe delivers a second dispute's win before its opening
      Then that dispute is stamped opened and won at the same moment
      And its later opening stops nothing

    @unit
    Scenario: A purchase disputed before each dispute was kept apart reads Stripe on each dispute event and stops only from then
      Given a purchase stamped disputed and won before disputes were kept one by one
      And Stripe holds a later chargeback on its payment that was never stamped and is still open
      When any dispute event for that payment arrives, an inquiry included
      Then billing reads the payment's disputes at Stripe and stamps each at our clock now
      And the purchase pays for nothing from now, while spend before now is paid as it was
      And the old dispute delivered again stops nothing
      But had Stripe already closed that later chargeback as won, it is stamped of no length and stops nothing

    @unit
    Scenario: A won event sent again for a purchase disputed before disputes were kept apart is not announced again
      Given a purchase stamped disputed and won before disputes were kept one by one, with no dispute kept on its own
      When the won event of that dispute is sent again during the rollout
      Then billing records the dispute as won at our clock now
      And ops are not told again that the dispute was won

    @unit
    Scenario: The win of a dispute the previous release left open is announced
      Given a purchase stamped disputed before disputes were kept one by one, still open, with no dispute kept on its own
      When Stripe delivers that dispute's win
      Then ops are told once that the dispute was won

    @unit
    Scenario: A win whose opening was never seen is announced once on a purchase whose disputes are kept apart
      Given a purchase whose first dispute is kept on its own and was won
      When Stripe delivers a second dispute's win before its opening
      Then ops are told once that the dispute was won

    @unit
    Scenario: A chargeback the previous release dropped is announced once when a won event is sent again
      Given a purchase stamped disputed and won before disputes were kept one by one, with no dispute kept on its own
      And Stripe holds a later chargeback on its payment that was never stamped and is still open
      When the won event of the first dispute is sent again
      Then ops are told once that the payment was disputed, and not again that a dispute was won

    @unit
    Scenario: A win the previous release recorded during the rollout is read again from Stripe
      Given this release stamped a chargeback on a purchase
      And the previous release, still serving, recorded its win on the purchase alone
      When any dispute event for that payment arrives
      Then billing reads the payment's disputes at Stripe and keeps the win the previous release recorded
      And spend the previous release paid from that win stays paid

    @unit
    Scenario: A chargeback the previous release dropped after our win is read from Stripe
      Given this release stamped a chargeback on a purchase and its win
      And the previous release, still serving, dropped a later chargeback on the same payment
      When any dispute event for that payment arrives, an inquiry included
      Then billing reads the payment's disputes at Stripe and stamps the later chargeback at our clock now
      And the purchase pays for nothing from then

    @unit
    Scenario: A purchase whose disputes only Stripe can say waits for Stripe
      Given a purchase stamped disputed and won before disputes were kept one by one
      When a dispute event for its payment arrives and Stripe cannot be read
      Then the webhook answers an error so Stripe delivers the event again
      And nothing on the purchase changes

    @integration
    Scenario: Disputes read from Stripe are written all or none
      Given a Postgres database and a purchase disputed before disputes were kept one by one
      When writing the disputes Stripe reports fails part way
      Then no dispute is kept, so the next event reads Stripe again

    @unit
    Scenario: A replayed win that finds another chargeback at Stripe still ends auto top-up
      Given a purchase disputed and won before disputes were kept one by one
      And Stripe holds a later chargeback on its payment
      When the old dispute's win is delivered again
      Then the later chargeback stops the purchase and its auto top-up ends

    @unit
    Scenario: A checkout recorded after a won dispute and a second chargeback stamps both
      Given Stripe won one dispute on a credits payment and a second chargeback is open
      When the paid checkout is recorded
      Then the purchase is recorded with both disputes, the second still open
      And it pays for nothing
      And ops hear of the win and of the open chargeback

    @unit
    Scenario: A second dispute that opens as an inquiry stops nothing
      Given a purchase whose first dispute was won
      When Stripe opens an inquiry on the same payment (warning_needs_response)
      Then the purchase keeps paying, with no new dispute stamped

    @integration
    Scenario: Two disputes won at the same time leave the purchase paying
      Given a Postgres database and a purchase whose second dispute opened here before the first one's win arrived
      When both wins are stamped at the same time
      Then both disputes end won and the purchase pays again

    @integration
    Scenario: A replayed win written while a second dispute opens leaves the second open
      Given a Postgres database and a purchase whose first dispute was won
      When the first win is delivered again at the same time as the second dispute opens
      Then the second dispute stays open and the first stays won

    @integration
    Scenario: A second chargeback after a won dispute stops the purchase again on paymentsim
      Given a paid credits checkout on paymentsim whose first dispute was won
      When paymentsim opens a second dispute on the same payment and every event is delivered again
      Then the purchase is disputed with two disputes, the second open

    @unit
    Scenario: A dispute won in a later month never lowers a month already sent
      Given a purchase that paid $2 in January and was disputed on January 20th
      And $3 of spend after the dispute that January's bill charged
      When the dispute is closed as won on February 5th
      Then January's credit-paid part is still $2
      And only February's spend after the 5th is paid from it

    @unit
    Scenario: An inquiry that closes without a chargeback never stops the credit
      Given a $10 purchase with $6 left
      When Stripe opens an inquiry on its payment (warning_needs_response)
      And the inquiry closes as warning_closed
      Then the purchase pays throughout, with no dispute stamped

    @unit
    Scenario: An inquiry that turns into a chargeback stops the credit from then
      Given an inquiry on a purchase's payment
      When Stripe says the dispute now needs a response, or took the funds
      Then the purchase pays for nothing from when we record that

    @unit
    Scenario: A refund or dispute that comes before the purchase is recorded still stops it
      Given Stripe refunded or charged back a credits payment before our webhook recorded it
      When the paid checkout is recorded
      Then billing reads the payment at Stripe and stamps the refund or the chargeback at our clock
      And a payment Stripe cannot be read for answers an error, so Stripe delivers it again

    @integration
    Scenario: A refund delivered before the paid checkout still stops the purchase on paymentsim
      Given a paid credits checkout on paymentsim that was refunded at once
      When charge.refunded is delivered before checkout.session.completed
      Then the purchase is recorded as refunded

    @integration
    Scenario: A dispute won before the purchase is recorded keeps the credit when the opening comes late
      Given Stripe closed a credits payment's dispute as won before our webhook recorded the purchase
      When the paid checkout is recorded, then charge.dispute.created arrives, each delivered twice
      Then the purchase is recorded disputed and kept at the same moment
      And the late opening stops nothing, so the purchase keeps paying

    @integration
    Scenario: A refund or chargeback that lands while the purchase is written still stops it
      Given Stripe refunds or charges back a credits payment after billing read it and before the purchase is written
      When charge.refunded or charge.dispute.created finds no purchase yet
      Then billing reads the payment again after the write and stamps it at our clock then
      And the same checkout delivered again stamps nothing more and tells ops nothing more

    @unit
    Scenario: A checkout delivered again reads the payment once and stamps what it finds
      Given a recorded credits purchase whose refund event never reached billing
      When the same paid checkout is delivered again
      Then billing reads the payment's standing at Stripe once, not twice
      And it stamps the refund that read finds at our clock then, telling ops once

    @unit
    Scenario: Any refund stops a purchase's remaining credit
      Given a $10 purchase with $6 left
      When part of its payment is refunded
      Then the purchase pays for nothing from the refund on
      And the spend it paid before the refund stays paid

  Rule: Credits pay billable rows, oldest purchase first

    @integration
    Scenario: Billing sums priced spend between allocation edges on ClickHouse
      Given priced, free and unconfirmed Strict spend rows in the ledger
      When billing reads the spend credits are allocated over, cut at the times allocation can change
      Then it gets one sum per stretch between those times and UTC day, of only the priced confirmed rows, oldest first

    @unit
    Scenario: A year of monthly purchases reads one sum per stretch and day, not every row
      Given an organisation that bought credits every month for 13 months and runs Strict every day
      And one purchase was disputed and won, and one was refunded
      When its balance and each month's credit-paid part are read
      Then the spend read answers at most one sum per UTC day and stretch between purchase, expiry, dispute and refund times
      And every answer equals allocation over each row

    @unit
    Scenario: The oldest purchase pays first
      Given a $10 purchase on the 1st and a $10 purchase on the 3rd
      When $12 of billable Strict spend lands after the 3rd
      Then the first purchase pays $10 and the second pays $2

    @unit
    Scenario: An expired purchase pays nothing
      Given a purchase that expired yesterday with money left
      When billable spend lands today
      Then that purchase pays none of it

    @unit
    Scenario: Spend before a purchase is never paid from it
      Given billable spend on the 1st and a purchase on the 2nd
      Then the purchase pays none of the spend from the 1st

    @unit
    Scenario: Tied timestamps give the same answer twice
      Given two billable rows at the same instant and one purchase that covers only one
      When allocation runs twice
      Then the same row is paid from credits both times, the one with the lower request id

    @unit
    Scenario: The balance is never shown below $0.00
      Given spend beyond the balance within the routing cache's 60 seconds
      Then the balance reads $0.00

    @unit
    Scenario: A check that costs more than what is left is split
      Given a purchase with $1 left
      When a $3 billable check lands
      Then credits pay $1 of it and $2 is left for the bill, or absorbed

    @unit
    Scenario: A purchase that expired in the window still counts what it paid before
      Given a purchase that paid spend before the window and expired inside it
      And a newer purchase that is still active
      When the window's credit spend is worked out
      Then the older purchase pays only what it had left, and the newer one keeps the rest

    @unit
    Scenario: An organisation that never bought credits reads no spend rows
      Given an organisation with no purchases
      When its balance, payer or monthly report is read
      Then no spend row is read and the monthly report sums the ledger as before

  Rule: The credits summary is read from purchases and billable spend

    @unit
    Scenario: The summary shows this month's credit spend and what expires within 30 days
      Given a purchase expiring in 20 days and one expiring in 90 days
      And credit spend earlier this month and last month
      When the summary is read
      Then usage this month counts only this month's credit spend
      And credits expiring in the next 30 days count only the first purchase's money left

    @unit
    Scenario: Each purchase shows whether it is active, used, expired, disputed or refunded
      Given an active, a spent, an expired, a disputed and a refunded purchase
      When the summary is read
      Then each shows its status
      And the active one shows the money it has left and the expired one what it left unused

  Rule: Who pays is one rule

    @unit
    Scenario Outline: The payer follows credits, then the monthly bill, then nobody
      Given an organisation whose credit balance is <balance> and which is <billing>
      And a usage-billed organisation's subscription carries the PII price line
      Then the payer is <payer>

      Examples:
        | balance | billing          | payer        |
        | $5      | usage-billed     | credits      |
        | $5      | not usage-billed | credits      |
        | $0      | usage-billed     | monthly_bill |
        | $0      | not usage-billed | none         |

    @unit
    Scenario Outline: A failed balance read is never free
      Given an organisation whose credit balance cannot be read and which is <billing>
      Then the payer is <payer>

      Examples:
        | billing          | payer        |
        | usage-billed     | monthly_bill |
        | not usage-billed | unknown      |

    @unit
    Scenario: A usage-billed organisation with no PII price line falls back at $0 credits
      Given a usage-billed organisation with no credit left
      And its subscription has no PII price line, or one added after now
      Then the payer is none, so Strict falls back to the basic check
      And a PII price line that cannot be read counts as there, so the payer is monthly_bill

  Rule: The monthly report bills only what credits did not pay

    @unit
    Scenario: Credits pay Strict only after acceptance and the bill takes the rest
      Given a $3 purchase on January 1st
      And $3 of guardrail checks from January 1st to 9th, before Strict was accepted
      And Strict accepted on January 10th
      And $5 of Strict spend from January 10th to 31st
      When January is reported
      Then credits pay $3 of the Strict spend
      And the bill carries $2
      And the guardrail checks draw no credit

    @unit
    Scenario: Credit already bought pays the bill with the release flag off
      Given a usage-billed organisation that bought credits while release_strict_credits was on
      And the flag is then turned off
      When the month is reported
      Then the report still subtracts what the credits paid, reading no release flag
      So the organisation is never billed for the same check twice

    @unit
    Scenario: A purchase after a sent total never lowers it
      Given January's PII total was already sent to Stripe
      When credits are bought mid-month
      Then the next total sent is never below the one already sent

    @unit
    Scenario: A Growth organisation whose payment failed is billed once
      Given a Growth organisation whose plan reads Free while its subscription still bills
      When the month is reported
      Then its Strict spend is billed once and never twice

  Rule: Purchases are kept on billing's own table

    @unit
    Scenario: Recording the same checkout session twice keeps one purchase
      Given a purchase recorded for a checkout session
      When the same session is recorded again
      Then the first purchase is returned and no second one is kept

    @unit
    Scenario: A purchase's dispute, win and refund are stamped once
      Given a recorded purchase
      When its payment intent is disputed, then kept, then refunded
      Then each moment is stamped on the purchase and a second stamp changes nothing

    @integration
    Scenario: Purchases are kept on Postgres
      Given a Postgres database
      When a purchase is recorded twice for one session and its dispute is stamped
      Then one row is kept with the stamped dispute, listed for its organisation oldest first

    @integration
    Scenario: A dispute won while its opening event is still being stamped keeps the credit paying
      Given a Postgres database and a recorded purchase
      When charge.dispute.closed as won and charge.dispute.created are stamped at the same time
      Then the purchase ends kept, whichever statement ran first
