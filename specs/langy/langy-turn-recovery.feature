Feature: Langy recovers from a failed turn without making the user re-ask
  As someone mid-conversation with Langy when a deploy, a timeout, or a busy
  agent kills the turn,
  I want Langy to quietly pick itself back up,
  so that a transient infrastructure hiccup does not cost me my question.

  # A turn failure arrives on the chat stream as a TYPED domain error
  # (langy_worker_restarting, langy_turn_timeout, langy_agent_unavailable,
  # langy_agent_at_capacity, langy_agent_session_lost, unknown). Because the
  # failures are typed, they can be HANDLED: a recovery policy keyed on the
  # kind decides whether to retry, how long to wait, how many times, and what
  # to say while it happens. Only when the policy gives up does the red error
  # card with its manual "Try again" appear.
  #
  # The retry re-drives the TURN. It never re-posts the user's message: the
  # message was already persisted before the turn ran, so re-sending it would
  # append a second copy of the same question to the conversation.

  @unit
  Scenario: A deploy interrupts the turn and Langy picks it back up
    Given Langy is answering a question
    When the worker restarts mid-answer and the turn fails
    Then the user does not see a red error card
    And Langy shows a quiet line saying it restarted and is picking up where it left off
    And Langy re-drives the turn on its own
    And the user's question appears in the conversation exactly once

  @unit
  Scenario: A busy agent is retried with a countdown, not an error
    Given every Langy worker slot is taken
    When the turn fails because Langy is at capacity
    Then Langy shows a quiet line saying it is busy and counting down to the retry
    And Langy waits longer before each further attempt
    And Langy gives up to an error card once its attempts are exhausted

  @unit
  Scenario: An unreachable agent is retried with a countdown, not an error
    Given Langy's agent cannot be reached
    When the turn fails because Langy is unavailable
    Then the user does not see a red error card
    And Langy shows a quiet line saying it is unavailable and counting down to the retry
    And Langy gives up to an error card once its attempts are exhausted

  @unit
  Scenario: A lost session is terminal and is never retried
    Given Langy lost the session backing this conversation
    When the turn fails
    Then Langy shows the error card immediately
    And Langy does not retry, because a retry would hit the same wall

  # When the worker STOPPED — its process died mid-reply, or the liveness sweep
  # re-dispatched it and it still never came back — the control plane has already
  # exhausted its own recovery. Re-driving from the browser only walks into the
  # same dead worker, which is what produced the flicker the user hated: a card
  # that flashed, vanished into a silent retry, and came back minutes later. So
  # "the worker stopped" is a FINAL state with its own specific copy, not an
  # auto-retry. Nothing was lost — the user's message is on record — so the card
  # offers a manual "Try again", but Langy does not re-drive on its own.
  @unit
  Scenario: The worker stops mid-reply and Langy shows a final, specific error
    Given Langy is answering a question
    When the worker stops before finishing and the turn fails
    Then Langy shows a card that says its worker stopped, specifically
    And the card offers a manual retry
    And Langy does not re-drive the turn on its own
    And the card never flickers away into a silent retry

  # A rejected model call comes back with the provider's own explanation, and
  # the card used to recite it: an out-of-credits account is a real fix that
  # "Something went wrong" hides. It cost too much. A provider's error body is
  # written for whoever holds the API key, and on a mediated call that is
  # LangWatch — a rejected key comes back quoted inside that sentence, so the
  # card was printing a platform credential to a customer. Masking it first is
  # not a fix: matching credential shapes only catches the shapes enumerated.
  @unit
  Scenario: A rejected model call never recites the provider's own message
    Given Langy's model call is rejected by the provider
    When the turn fails and the error reaches the panel
    Then the card keeps the friendly reply-failed framing
    And the provider's own sentence appears nowhere on it
    And it suggests trying again or picking a different model

  # Nothing actionable is lost, because the part a customer could act on was
  # never the prose — it was which failure it was. The provider says that in a
  # discriminant, a value from a set it enumerates, which cannot carry a key.
  @unit
  Scenario: An out-of-allowance model call is promoted by reason code, not by message
    Given Langy's model call is rejected because the account has no allowance left
      # "usage_limit_reached", "codex_plan_limit", "insufficient_quota" or
      # "billing_hard_limit_reached", depending on which backend answered
    When the turn fails and the error reaches the panel
    Then the failure is promoted to the plan-limit card by its reason code
    And the customer reads copy written by LangWatch for that case
    And the provider's own sentence still appears nowhere

  # Provider bodies are untrusted on every surface, including logs: an invalid
  # credential response can quote the credential. The relay therefore extracts
  # only bounded identifier-shaped discriminants from known JSON paths. When
  # there is no code, the HTTP status supplies a stable handled reason and the
  # body contributes only its kind (json, html, text, binary, or empty).
  #
  # See dev/docs/adr/045-domain-errors-handled-boundary.md for the handled-
  # error contract this block follows.
  #
  # Bindings: services/langyagent/adapters/otelrelay/llmproxy_body_test.go

  @unit
  Scenario: Provider JSON discriminants become handled error reasons
    Given a relayed model call is rejected with provider JSON
    When the JSON names a code or type in a known provider dialect
    Then that bounded identifier becomes the reason under "llm_upstream_error"
    And a specific code wins over a broad type
    And no message field enters the handled error or logs

  @unit
  Scenario: Observed upstream response shapes become safe handled errors
    Given the relay receives usage-limit JSON, message-only invalid-model JSON,
      a plain proxy 502, a Cloudflare HTML interstitial, or a binary body
    When it captures the failed model call
    Then each failure has a stable provider or HTTP-derived handled reason
    And its metadata contains only the HTTP status and body kind
    And operators can distinguish the shapes without recording their contents

  @unit
  Scenario: Every upstream HTTP status maps to a stable reason code
    Given a provider rejection carries no identifier-shaped discriminant
    When the relay derives the handled reason from the HTTP status
    Then every client-error and server-error status yields a named reason
    And two failures with the same status always carry the same reason

  @unit
  Scenario: A provider body's shape is classified for safe logging
    Given a provider rejection arrives as JSON, HTML, plain text, binary, or empty
    When the relay classifies the body
    Then the classification records only the kind, never the contents
    And HTML is recognised whether declared by the header or sniffed from the body

  @unit
  Scenario: A stream error with no HTTP status still carries a reason
    Given a model call fails inside a 200 event stream
    When the relay captures the in-stream failure
    Then the capture carries a stable stream-error reason
    And it never leaves the failure without a reason to classify on

  @unit
  Scenario: The gateway's provider header rides into an untyped capture
    Given the gateway names the provider that produced a forwarded rejection
    When the relay captures that rejection as an upstream error
    Then the provider's name is kept in the capture's metadata
    And an operator can tell which provider said no without the body

  # A provider can coincidentally emit the same type/code/message triplet as
  # herr. Shape is not provenance. herr.WriteHTTP marks LangWatch-authored
  # envelopes with a response header whose value must match the body code; the
  # gateway strips that header from every forwarded provider response.
  @unit
  Scenario: Only a marked LangWatch envelope is trusted as a handled error
    Given a provider body looks exactly like a LangWatch handled-error envelope
    When it has no matching LangWatch handled-error response marker
    Then the relay treats it as untrusted provider JSON
    And its message and metadata are discarded
    But a marked LangWatch envelope round-trips losslessly

  # The marker proves who wrote the envelope, not who wrote the sentence
  # inside it: the gateway's own upstream-relay codes carry text derived from
  # the provider's response, so the relay drops their prose while keeping the
  # typed code and reasons.
  @unit
  Scenario: Upstream-relayed prose is scrubbed from marked provider_error envelopes
    Given a marked LangWatch envelope carries a gateway upstream-relay code
    When the relay decodes it as a trusted handled error
    Then its message and tips are dropped before the capture
    And a marked envelope for a gateway-authored rejection keeps its message

  # A chain that exhausted its credentials says so in its own harmless
  # sentence, and holds what each provider actually said one level down, in a
  # per-attempt reason. Scrubbing only the outermost message would keep every
  # sentence that was worth scrubbing.
  @unit
  Scenario: Upstream-relayed prose is scrubbed from nested attempt reasons too
    Given a marked LangWatch envelope wraps per-attempt upstream-relay reasons
    When the relay decodes it as a trusted handled error
    Then every relayed message in the reason chain is dropped, at any depth
    And the typed codes of those reasons survive intact

  # A real envelope can arrive unmarked: an older gateway pod mid-rollout, or
  # a hop that strips the header. Trust stays strict, but the mismatch must be
  # diagnosable rather than a silent downgrade to generic copy.
  @unit
  Scenario: A stripped or mismatched marker on an envelope-shaped body is diagnosable
    Given a rejection body has the exact shape of a LangWatch envelope
    But its marker is absent or names a different code
    When the relay refuses to trust it
    Then a warning records the body's code and the marker's value
    And no message content enters that warning

  @unit
  Scenario: Untrusted provider prose never enters relay logs
    Given a provider rejection contains an API key or other untrusted prose
    When the relay normalizes the rejection as a handled upstream error
    Then its logs contain only the HTTP status, body kind, and bounded reason
    And the provider prose is absent from every log field

  # The flicker had a second cause independent of the worker-stopped loop: for the
  # kinds that DO auto-retry, the red card rendered for a single frame before the
  # retry timer armed. The card must not appear at all when an automatic retry is
  # about to run — recovering beats failing from the very first paint.
  @unit
  Scenario: An about-to-retry failure never flashes the error card
    Given a turn failed with a kind Langy auto-retries
    When the failure first reaches the panel
    Then the error card does not render, not even for one frame
    And the calm recovering line is what the user sees

  @unit
  Scenario: An unrecognised failure is never retried
    Given the turn fails with a kind Langy does not recognise
    When the failure reaches the panel
    Then Langy shows the error card immediately
    And Langy does not retry, because it cannot know what it is retrying into

  # A missing prerequisite is NOT a failure and NOT a dead end. "Do not retry"
  # here means something completely different from "give up": no amount of
  # backing off connects someone's GitHub account, but there is a perfectly good
  # next action and the UI's job is to offer it where the turn stopped. Painting
  # this red would be the product blaming the user for not having finished
  # onboarding.
  #
  # Crucially, Langy works this out by WATCHING WHAT THE AGENT RUNS, not by
  # asking the agent to say so. The old design told the model to print a marker
  # into its reply and then regexed the reply to draw the card — an LLM asked to
  # be a reliable state machine in prose. It could forget, paraphrase, or say it
  # on a turn that never touched GitHub. We can see it run `gh`.
  @unit
  Scenario: Langy reaches for GitHub and the user has not connected it
    Given the user has not connected their GitHub account
    When Langy runs a command that needs GitHub
    Then the turn stops
    And the user does not see a red error card
    And Langy offers a Connect button in the conversation, where the turn stopped
    And Langy does not retry on its own, because only the user can connect it
    And the stalled turn counts nothing against the daily pull-request cap

  # The false-positive guard, and the reason this is not a blanket pre-flight:
  # most turns never touch GitHub, and stopping them all to demand a connection
  # would break every other request.
  @unit
  Scenario: A turn that never needs GitHub is untouched
    Given the user has not connected their GitHub account
    When Langy answers a question that needs no GitHub access
    Then the turn completes normally
    And the user is never asked to connect anything

  @unit
  Scenario: Local git work does not demand a GitHub account
    Given the user has not connected their GitHub account
    When Langy makes a local commit but never talks to the remote
    Then the turn completes normally
    And the user is never asked to connect anything

  # A failed command is the agent's to read and work around: a missing label,
  # file or tool also prints "not found". Only git or gh saying the GitHub App
  # cannot reach the repository ends the turn on the repository card.
  @unit
  Scenario: A failed GitHub command that is not about repository access keeps the turn going
    Given the user has connected GitHub
    When Langy runs a GitHub command that fails because a label, file or tool is missing
    Then the turn keeps going and Langy sees the failure
    And the user is not told the repository isn't available to Langy

  @unit
  Scenario: Git or gh saying the repository cannot be reached ends the turn on the repository card
    Given the user has connected GitHub
    When git or gh reports the repository is not found or not writable for the GitHub App
    Then the turn stops
    And the user is told the repository isn't available to Langy

  @integration
  Scenario: Connecting GitHub resumes the turn without a duplicate message
    Given a turn stopped because GitHub was not connected
    When the user connects their GitHub account from the card
    Then Langy re-drives the turn without the user retyping anything
    And the conversation holds exactly one copy of the user's message
    And the resumed turn counts against the daily pull-request cap only the pull requests it opens
    And the resumed turn runs with the GitHub token in place

  @unit
  Scenario: A turn that already changed something is not silently replayed
    Given Langy already ran a tool that changes the project during this turn
    When the turn then fails with an otherwise-recoverable error
    Then Langy does not retry automatically
    And the user is offered the error card, so the replay is their decision

  @integration
  Scenario: A retry re-drives the turn instead of re-posting the message
    Given a Langy turn failed after the user's message was persisted
    When the turn is retried, automatically or from the error card
    Then the conversation holds exactly one copy of the user's message
    And the retried turn runs against the message already on record

  # The retried turn continues the same agent session, so the plan the failed
  # turn wrote and the calls it ran are still the context it works in. The
  # retry used to drop the failed reply from the panel, and the plan card went
  # with it.
  @unit
  Scenario: Trying again keeps the plan the failed turn wrote
    Given a Langy turn wrote a plan and then failed
    When the user tries again from the error card
    Then the failed reply stays on screen with its plan
    And the retried turn's answer appears below it

  # ---------------------------------------------------------------------------
  # The control plane must never fail a turn that already finished
  # ---------------------------------------------------------------------------

  # The liveness timer's queue payload captures the conversation state at the
  # moment it is armed — in that snapshot the turn is ALWAYS still in flight.
  # Deciding on the snapshot meant every quiet-but-successful turn was
  # re-dispatched and then terminally failed AFTER its answer had landed.
  @unit
  Scenario: The liveness timer stands down when the turn already completed
    Given a turn completed and its answer is on record
    When the liveness timer for that turn fires late
    Then it re-reads the conversation's current state, not its armed snapshot
    And it sees no turn in flight and does nothing

  @unit
  Scenario: The liveness timer stands down when a newer turn superseded the armed one
    Given the armed turn was superseded by a newer turn
    When the liveness timer fires
    Then it does not touch the newer turn and does not fail the old one

  # The heartbeat is refreshed only by a frame the worker posts to the control
  # plane, and the key it writes lives ten seconds. A loaded host can swallow
  # that much worker-to-app traffic without anything being wrong, so a lapsed
  # heartbeat on its own says nothing about whether the worker is running. What
  # the turn is still DOING says it. The record kept for reviving a turn ages
  # out well before a long turn ends, so its absence is routine on a long turn:
  # a five-minute answer plus one missed heartbeat window must never be
  # reported to the user as a worker that stopped while the worker is
  # mid-answer.
  @unit
  Scenario: A turn still doing work is not failed because its heartbeat lapsed
    Given a turn whose heartbeat has lapsed but which is still recording activity
    And nothing on hand to revive that turn with
    When the liveness timer fires
    Then the turn is left running and the check is armed again
    And the turn is not failed and not re-dispatched

  @unit
  Scenario: A turn that really stalled with nothing to revive it is failed
    Given a turn whose heartbeat has lapsed and which has recorded no activity for longer than the stall window
    And nothing on hand to revive that turn with
    When the liveness timer fires
    Then the turn fails as a worker that stopped
    And no re-dispatch is attempted

  # A pod restart routinely takes longer than the stall window: the new pod
  # has to be scheduled, boot and pass readiness. While the turn's revival
  # record is still parked, the record decides, not the stall window, so a
  # restart that comes back inside the record's lifetime picks the turn up.
  @unit
  Scenario: A turn whose worker restarted slower than the stall window is revived
    Given a turn whose heartbeat lapsed and which has recorded no activity for longer than the stall window
    And the turn's revival record is still parked with the worker's checkpoint
    When the liveness timer fires
    Then the turn is re-dispatched from its revival record
    And the turn is not failed

  @unit
  Scenario: A worker that died without a checkpoint is still failed after the stall window
    Given a turn whose heartbeat lapsed and which has recorded no activity for longer than the stall window
    And the turn's revival record is parked without a checkpoint
    When the liveness timer fires
    Then the turn fails as a stopped worker
    And it is not re-dispatched

  # A turn can finish while LangWatch itself is restarting. Its worker keeps the
  # finished answer and retries it for several minutes, and the liveness timer
  # asks the worker before it calls a silent turn stopped.
  @unit
  Scenario: A finished answer is delivered once LangWatch is back from a restart
    Given a turn that finished while LangWatch was restarting
    When the first attempts to deliver the answer fail
    Then the worker manager retries until the answer lands
    And the worker stays in service, still taking the next message, until the answer landed

  @unit @integration
  Scenario: A silent turn its worker still holds is not failed
    Given a turn whose heartbeat lapsed and which has recorded no activity for longer than the stall window
    And its worker still holds the turn while it delivers the answer
    When the liveness timer fires
    Then the turn is left running and the check is armed again
    And the turn is not failed

  @unit @integration
  Scenario: An answer the worker could not deliver fails as undelivered
    Given a turn whose worker finished but gave up delivering the answer
    And the turn has recorded no activity for longer than the stall window
    When the liveness timer fires
    Then the turn fails saying the answer could not be delivered
    And it does not fail as a worker that stopped

  @unit @integration
  Scenario: A checkpoint no worker took in time waits for the next message
    Given a running turn that the worker handed off with a resume token on shutdown
    And no worker took the checkpoint before its revival record was about to lapse
    When the liveness timer fires
    Then the checkpoint is kept on the conversation for the next message
    And the turn is not failed

  @unit
  Scenario: A checkpoint outlasts a late liveness check
    Given a running turn that the worker handed off with a resume token on shutdown
    When the liveness check is retried later than the revival window, after the queue's longest retry wait
    Then the revival record still holds the checkpoint
    And the checkpoint is kept on the conversation for the next message

  # A checkpoint is taken once: the revive that a worker accepted drops it from
  # the turn's revival record, so the record no longer looks like one that
  # waits for a worker.
  @unit
  Scenario: A checkpoint a worker took is not revived a second time
    Given a running turn whose revival record holds a checkpoint
    When a worker accepts the revive
    Then the checkpoint is dropped from the revival record
    And a later dispatch of the turn is not another revive

  @unit
  Scenario: A revived turn whose worker died is failed, not resumed from its old checkpoint
    Given a turn that a worker revived from its checkpoint
    And the turn has recorded no activity for longer than the stall window
    And no worker holds the turn any more
    When the liveness timer fires
    Then the turn fails as a stopped worker, or as undelivered when the worker says so
    And the old checkpoint is not kept for the next message

  @unit
  Scenario: A revived turn its worker still holds keeps running past the revival window
    Given a turn that a worker revived from its checkpoint
    And the turn has gone silent after the revival window
    And its worker still holds the turn
    When the liveness timer fires
    Then the turn is left running and the check is armed again
    And the checkpoint is not moved to the next message

  @unit
  Scenario: A read-only turn revived after a restart keeps its read-only key
    Given a read-only turn whose worker revoked its key on shutdown
    When the turn is revived with a fresh session key
    Then the fresh key carries the read-only ceiling the turn ran under, never full access

  # An idle worker revokes its session key when it exits, and the revival record
  # of a turn not yet delivered may still carry that key.
  @unit
  Scenario: A turn delivered again after its key was revoked runs on a fresh key
    Given a turn whose revival record carries a session key that was revoked or has expired
    When the turn is dispatched
    Then a fresh session key is minted under the same ceiling and kept in the revival record
    And the worker is handed the fresh key

  @unit
  Scenario: A key not known to be revoked is dispatched as it is
    Given a turn whose session key is live, has no row yet, or cannot be checked
    When the turn is dispatched
    Then the worker is handed that same key
    And no key is minted

  @unit
  Scenario: A team turn's key is never replaced by a person's
    Given a team turn whose revival record carries the team key
    When the turn is dispatched
    Then the worker is handed the team key, even if it was revoked
    And no key is minted

  # Every turn is dispatched at once and again from the outbox. The worker that
  # ran the turn knows the second copy, but that worker may be gone by the time
  # the copy lands, so the turn's ending is marked beside its revival record.
  @unit
  Scenario: A finished turn delivered again does not run a second time
    Given a turn whose answer is recorded
    And a copy of its dispatch is still queued
    When that copy is delivered
    Then the turn is not sent to a worker again

  @unit
  Scenario: A failed turn delivered again does not run a second time
    Given a turn whose failure is recorded
    And a copy of its dispatch is still queued
    When that copy is delivered
    Then the turn is not sent to a worker again

  @unit
  Scenario: A turn whose ending could not be recorded can still be delivered again
    Given a turn that ended but whose ending could not be recorded
    When the turn is delivered again
    Then the turn is sent to a worker

  @unit
  Scenario: A handed-over turn still resumes when it is delivered again
    Given a turn that the worker handed off with a resume token on shutdown
    When the turn is delivered again
    Then a worker revives the turn from the resume token

  @unit
  Scenario: The next turn still runs after the previous one finished
    Given a conversation whose previous turn finished
    When the next turn is dispatched
    Then the next turn is sent to a worker

  @unit
  Scenario: Trying again runs a new turn however the one before it ended
    Given a message whose turn finished, failed or was stopped by a person
    When the person tries again, and once more after that turn ends the same way
    Then each try is a turn of its own and is sent to a worker
    And the turns that ended are not sent to a worker again

  @unit
  Scenario: A running turn a person stopped stays stopped when it is delivered again
    Given a running turn that a person stopped
    And a copy of its dispatch is still queued
    When that copy is delivered
    Then the turn is not sent to a worker again

  @unit
  Scenario: The next message still runs after a person stopped the turn before it
    Given a conversation whose previous turn a person stopped
    When the person sends the next message
    Then the new turn is sent to a worker

  @unit
  Scenario: A turn waiting on a person is not taken for finished
    Given a running turn that waits on a person to allow a command
    When the turn is delivered again
    Then the turn is sent to a worker

  @unit
  Scenario: A finished mark that cannot be written never costs the answer
    Given the store holding revival records refuses the request
    When the worker posts the end of the turn
    Then the answer or the failure is still recorded and the worker is told the turn ended
    And the refused mark is logged

  @unit
  Scenario: A finished turn stays finished while its answer is still being delivered
    Given a finished turn whose worker posts heartbeats while it delivers the answer
    When the delivery takes as long as the worker allows
    Then the turn is still marked finished for as long as its revival record lives

  @unit
  Scenario: A worker that checkpoints on shutdown leaves the same turn running
    Given a running turn whose revival record is parked
    When the worker hands the turn off with a resume token on shutdown
    Then the resume token is written into the revival record with its full lifetime
    And the conversation stays on the running turn instead of going idle

  @unit
  Scenario: A handoff with no revival record left keeps the next-message resume
    Given a running turn whose revival record already aged out
    When the worker hands the turn off with a resume token on shutdown
    Then the conversation goes idle with the token pending for the next message

  @integration
  Scenario: A turn handed off on shutdown resumes after a worker gap longer than the stall window
    Given a running turn that the worker handed off with a resume token on shutdown
    And no worker answered for longer than the stall window
    When the liveness timer fires
    Then the turn is re-dispatched as a revive carrying the resume token
    And the revive carries a fresh session key, not the one the exiting worker revoked

  # A turn ends on its terminal frame. The manager still bounds it twice, so a
  # wedged agent cannot hold a worker forever: an overall limit the operator
  # sets (hours, so a long evaluation run fits several times), and an idle
  # limit that stops a turn producing nothing but heartbeats. A tool call that
  # is still open is work in progress, so the idle limit waits for it; the
  # tool's own timeout bounds it.
  @unit
  Scenario: A turn runs for as long as the operator's turn limit allows
    Given the manager's turn limit is set by the operator
    When a turn keeps producing output past half an hour
    Then the turn keeps running until it ends or reaches the turn limit
    And a turn that reaches the limit fails as timed out

  @unit
  Scenario: A turn that produces nothing but heartbeats is stopped as idle
    Given a running turn with no tool call open
    When it produces only heartbeats for longer than the idle limit
    Then the turn fails as stopped for producing nothing

  @unit
  Scenario: A turn waiting on a long tool call is not stopped as idle
    Given a running turn with a tool call open
    When the tool call runs longer than the idle limit
    Then the turn keeps running

  # A cut turn is a long one, so most of its answer is already on the live
  # stream when the watchdog stops it. That answer is kept, and the user picks
  # the work up with a follow-up rather than rerunning hours of it.
  @unit
  Scenario: A turn the watchdog stopped keeps what it said and ran
    Given a running turn that wrote a paragraph and finished a tool call
    When the watchdog stops it at the turn limit or for going idle
    Then the failed turn is recorded with that paragraph and call as its message
    And the parts have the same shape a completed turn records

  @unit
  Scenario: A turn the watchdog stopped tells the user its work is kept
    Given the watchdog stopped a turn at the turn limit or for going idle
    When the user reads the failure
    Then it says the turn's work so far is kept and a follow-up continues it
    And it is not rerun on its own

  # The record kept for reviving a turn was given its lifetime once, when the
  # turn was dispatched, and nothing extended it. So a turn that ran longer than
  # that lifetime lost the record while the worker was still working, and there
  # was nothing to revive it with for the rest of the answer. The heartbeat is
  # already the proof that the worker is alive, so it is what extends the
  # record. It extends the lifetime only, because a heartbeat says the worker is
  # alive, not that anything about the turn's resume inputs changed.
  @unit
  Scenario: A heartbeat keeps the turn's revival record alive
    Given a turn that has been running for longer than the revival record lives
    When the worker posts a heartbeat
    Then the revival record is given its full lifetime again
    And the record itself is not rewritten

  @unit
  Scenario: A revival record that already aged out is not recreated
    Given a turn whose revival record has already expired
    When the worker posts a heartbeat
    Then nothing is written back, and the heartbeat still counts as liveness

  @unit
  Scenario: A heartbeat still counts when the revival record cannot be reached
    Given the store holding revival records refuses the request
    When the worker posts a heartbeat
    Then the turn is still marked as alive
    And the frame is not rejected

  @unit
  Scenario: A late failure never overwrites a completed answer
    Given a turn completed and the conversation is idle
    When a stale failure for that turn still reaches the conversation
    Then the conversation stays idle with its answer intact
    And no error is recorded over the completed turn

  @unit
  Scenario: A turn reaches exactly one terminal, first writer wins
    Given a turn's completion and a stale failure race each other
    When both try to terminate the same turn
    Then only the first terminal is recorded
    And the second is collapsed as a duplicate, like a tool call's terminals

  # The coding agent runs with its own retry off, so the relay is what retries
  # a burst rate limit: it re-sends the call a bounded number of times inside
  # the same call, waiting what the provider's Retry-After names, or a short
  # fixed backoff when it names nothing. Only then does the 429 reach the
  # agent, and the cut rules below apply to it.

  @unit
  Scenario: A rate-limited call is re-sent by the relay after the provider's Retry-After
    Given the model provider answers a relayed call with a burst rate limit and a Retry-After
    When the relay reads the answer
    Then it waits the Retry-After, or a short fixed backoff when none is named, and sends the same call again
    And a call that lands on the re-send answers the agent as if nothing happened
    And at most two re-sends are made inside one call

  @unit
  Scenario: A rate limit that outlasts the relay's retries passes through
    Given the model provider keeps rate-limiting a relayed call through the relay's re-sends
    When the re-sends are spent
    Then the 429 reaches the agent with its headers and body unchanged
    And the captured cause names the rate limit

  @unit
  Scenario: A hard limit, a long Retry-After or a body too large to hold is not re-sent
    Given the model provider rejects a relayed call with a rate limit that names a plan limit, asks for a wait past the relay's bound, or the call's body is past the size the relay holds
    When the relay reads the answer
    Then it does not wait and does not re-send
    And the answer passes through at once

  # A provider rate limit is retryable by every SDK's book, and for a burst
  # (tokens-per-minute) that is right: back off a little and the call lands.
  # But a PLAN limit ("usage limit reached until next week") answers every
  # retry identically, and the coding agent's ever-growing backoff turns that
  # into an hours-long silent spinner: the turn never fails, so the plan-limit
  # card the panel already knows how to draw never gets its chance. The relay
  # sits between the agent and the gateway and is the one place that sees every
  # rejected call, so it is the one that ends the loop: it converts the hard
  # rate limit into a failure the agent's SDK treats as final, keeping the
  # provider's own body so the turn's error frame still names the real cause.

  @unit
  Scenario: A provider that says its usage limit is reached fails the turn at once
    Given the model provider rejects a relayed call with a rate limit that names its usage limit as reached
    When the relay answers the coding agent
    Then the answer is a failure the agent's SDK does not retry
    And it carries the provider's own error body unchanged
    And the turn fails with the plan-limit explanation instead of spinning

  @unit
  Scenario: A rate-limit burst keeps its normal retries, then is cut
    Given the model provider rate-limits relayed calls without naming a deterministic limit
    When the same conversation's calls keep being rate-limited without interruption
    Then the first two rejections pass through for the SDK's own backoff
    And the third uninterrupted rejection becomes a failure the SDK does not retry
    But any other answer in between, a success or a different error, starts the count over

  @unit
  Scenario: A rate-limited conversation never blocks a healthy one
    Given one conversation has been cut off at a hard rate limit
    When a different conversation's calls are relayed
    Then they pass through untouched with their own fresh count

  # A provider can also fail AFTER answering 200: the stream opens, then an
  # in-stream error event (OpenAI's insufficient_quota) ends it. Status-based
  # cutting never sees these, every retry re-opens a fresh 200 stream and
  # dies the same way, the same silent spinner with a different door.

  @unit
  Scenario: A hard limit delivered inside a 200 stream is cut like a rejected call
    Given the model provider opens a 200 stream on a relayed call
    And ends it with an in-stream error event naming exhausted quota
    When the agent's SDK retries the call
    Then the relay answers the retry with a failure the SDK does not retry
    And it carries the provider's own error payload
    And the turn fails with the plan-limit card selected by the in-stream reason code

  @unit
  Scenario: A clean stream clears the in-stream failure capture
    Given a conversation's relayed call previously ended with an in-stream error event
    When a later relayed call streams to completion without an error event
    Then the capture is cleared and later calls pass through untouched

  # A gateway can forward an upstream rejection as a 200 whose Content-Type
  # says event-stream but whose body is ONE bare JSON error object (seen live:
  # Anthropic rejecting a parameter, and a spent credit balance). Passed on as
  # a 200, the SDK read a stream that ended without a stop reason and retried
  # a deterministic refusal five times.
  @unit
  Scenario: A bare JSON error body under a stream content type is captured as the cause
    Given the model provider rejects a relayed call
    And the gateway forwards the rejection as a 200 stream whose body is one bare JSON error object
    When the relay answers the agent's SDK
    Then the SDK receives the same body with the status the error type stands for, 400 for an invalid request
    And the rejection's reason code is captured as the turn's LLM cause
    And the provider's own prose stays out of the capture

  @unit
  Scenario: A bare JSON error that is transient keeps its retries
    Given the gateway forwards an overloaded or rate-limited provider as a 200 stream of one bare JSON error object
    When the relay answers the agent's SDK
    Then the SDK receives the provider's own retryable status for it
    And a healthy stream is passed through untouched

  # The turn stream's terminal error entry shares its `type: "error"`
  # discriminant with the SSE transport's own protocol failure frame. The
  # transport once claimed every such frame for itself, so the one entry that
  # names the real failure killed the subscription instead: watching a turn
  # fail LIVE showed the generic unknown card, while reloading the same
  # conversation showed the correct one from the durable record. The live road
  # and the reload road must end at the same card.
  @unit
  Scenario: A live-watched failure shows the same card a reload shows
    Given the user is watching Langy answer when the turn fails
    When the failure reaches the open conversation
    Then the user sees the card that names what actually went wrong
    And it is the same card a reload of the conversation would show
    And the generic something-went-wrong card never appears in its place

  @unit
  Scenario: A genuinely dead stream still names the durable failure
    Given the live connection drops before Langy can say what went wrong
    When the turn's failure is already on the conversation's record
    Then the user sees the card naming that recorded failure, not a generic apology

  # A broken stream is not a failed turn. On a flaky link the worker's relay
  # reconnects and the answer then arrives in bursts; every streamed piece was
  # one synchronous re-render, so a burst nested past React's update limit,
  # which threw inside the stream and showed the generic card under an answer
  # that went on to complete. The card is for turns that failed, nothing else.
  @integration
  Scenario: A burst of streamed text does not fail the turn
    Given Langy is streaming an answer
    When many pieces of the answer arrive at once, as they do after a connection catches up
    Then the whole answer shows
    And no error card appears

  @unit
  Scenario: An error the turn outlived clears itself
    Given the stream broke while Langy was answering and an error card is showing
    When the conversation's record shows that turn completed and the transcript carries its answer
    Then the error card goes
    And the recorded answer replaces the cut-off one

  @unit
  Scenario: A turn that really failed keeps its error card
    Given the stream broke while Langy was answering and an error card is showing
    When the conversation's record shows that turn failed
    Then the error card stays

  # The turn runs on the server whether or not the panel's connection to it
  # holds. A connection that gave up (a deploy, a flaky network, a proxy drop)
  # used to end the panel's stream with an unnamed error, so a turn that went on
  # to open a pull request showed "Something went wrong", and "Try again" started
  # a second turn. A lost connection is followed, not reported.
  @unit
  Scenario: A lost connection follows the running turn instead of failing it
    Given Langy is answering a question
    When the panel's connection to the turn is lost and does not come back on its own
    Then the panel reattaches to the same turn and keeps showing it as it runs
    And what the panel already showed is not shown twice
    And no error card or "Try again" appears while the record holds the turn as running

  @unit
  Scenario: A reattach to a turn longer than its buffer drops nothing it had not shown
    Given Langy is answering a question with more entries than the turn's buffer keeps
    When the panel's connection to the turn is lost and the panel reattaches
    Then the panel skips only the replayed entries it already showed, by their buffer id
    And every entry after those is shown once

  @unit
  Scenario: A stream the server refused by name still fails the turn
    Given Langy is answering a question
    When the server refuses the turn's stream with a named error
    Then the panel does not reattach
    And the card names that refusal

  @unit
  Scenario: The previous turn's completion never clears an error about a new message
    Given the last turn had already completed when a new message failed to send
    When the record still shows that last turn completed
    Then the error card about the new message stays

  @unit
  Scenario: A deployment with no Langy agent says so instead of an unexpected error
    Given the api runs without a Langy agent and refuses the turn with langy_agent_not_configured
    When the refusal reaches the panel, with or without its tRPC envelope
    Then the card reads "Langy isn't set up on this deployment" and says how to enable the agent
    And it offers no "Try again", since a retry is refused the same way

  @unit
  Scenario: Refusals that answer the same way every time offer no retry
    Given a turn refused with langy_not_enabled, langy_skill_not_available or langy_dispatch_rejected
    Then the card shows that code's registered copy and no "Try again" action

  # A 502 agent_error with empty reasons once read "rejected upstream" and was
  # marked non-retryable, while a plain resend worked.
  @unit
  Scenario: A failed reply with no recorded cause does not claim an upstream rejection
    Given the agent reported the turn failed and no cause was captured for it
    When the failure reaches the control plane with no reasons
    Then the error is retryable and is not blamed on the provider
    And its tips say the reply failed and the message can be sent again, without claiming an upstream rejection
    And the card offers "Try again"

  @unit
  Scenario: A bare failure code still reads the reasons on the durable record
    Given a turn failed and its typed failure is on the durable record
    When the live error carries only the code langy_agent_errored
    Then the card is chosen from the durable record's reasons
    But a turn-start refusal with a different code is shown ahead of an older durable failure

  # A reply ends for the person when its end frame reaches the panel. Its terminal event is folded
  # and the conversation's admission released a moment later, by subscribers in the worker.
  @unit @integration
  Scenario: A message sent right after a reply ends waits for the reply to be saved
    Given Langy's reply has ended on the panel
    And the conversation's admission is still held by that reply
    When the person sends a follow-up or clicks a card
    Then the send waits for the reply to release the conversation, up to 10 seconds
    And the follow-up runs without a "Langy is still replying" card

  @unit
  Scenario: A fold that still reads running for an ended turn does not refuse the send
    Given Langy's reply has ended on the panel
    And the conversation's record still says that reply is running
    When the person sends a follow-up
    Then the send waits for the record to catch up instead of refusing it as busy

  @unit
  Scenario: A reply whose save outlasts the wait answers retry shortly, not still replying
    Given Langy's reply has ended on the panel
    And the conversation is still held after 10 seconds
    When the person sends a follow-up
    Then the send is refused as temporarily unavailable, which the panel retries on its own
    And it is never refused as "Langy is still replying"

  @unit
  Scenario: A send while Langy is still replying is refused at once
    Given Langy is still writing its reply
    When a second message is sent to the conversation
    Then it is refused as "Langy is still replying" without waiting

  @unit
  Scenario: A turn handoff written during a rolling deploy parses on either release
    Given replicas on the previous release and on this one serve together
    When one release stashes a turn handoff and the other reads it
    Then the handoff is found, never treated as missing
