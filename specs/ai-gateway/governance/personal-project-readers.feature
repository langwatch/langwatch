Feature: What reads across an organisation keeps personal projects private
  Some screens, exports and feeds answer for a whole organisation. They follow the same rule as the
  project itself: what is inside a closed personal project is shown to its owner alone.
  Decision: ADR-272. The words, the people, and what "closed" and "open" mean:
  personal-project-privacy.feature.

  Rule: The audit log says what happened in a personal project, not what was in it

    # The details of a row: its payload, arguments, before, after and error text.
    # Fay is not an admin: her custom role on the organisation lets her read the audit log.

    @integration
    Scenario: PP45 The audit log shows that something happened, not what was in it
      Given Olive saved a prompt holding "the heron lands at noon" in her personal project
      When "Acme" is closed
      Then the audit log shows Adam, Fay and Vera that she saved a prompt, where and when
      And the details of that row are blank for them, on the page and in the CSV
      And Olive reads that row whole
      And rows of the shared project "Shop" are whole for everyone

    @integration
    Scenario: PP45b The page and the CSV say why details are missing
      Given an audit log row whose details are hidden from the reader
      When they open the audit log
      Then the row says "Details hidden"
      And its detail says that this is a personal project, and that its details, including any error, are shown only to its owner
      And the CSV leaves the detail cells blank and says the same in a last column
      And a CSV with no such row has no such column

    @integration
    Scenario: PP45c Who looked, and who was given the right, stays readable
      When "Acme" is closed
      Then Adam reads the rows for a look, and for giving or taking the right, whole

    @integration
    Scenario: PP41b With overseer access on, the audit log is whole for an overseer
      When "Acme" is open
      Then Adam and Vera read every row about "Acme"'s projects whole, one that names a project only in its details included
      But the details about Olive's project stay blank for Fay, who is no overseer

    @integration
    Scenario: PP45d A failed action still reads as failed
      Given an action in Olive's personal project failed
      When "Acme" is closed
      Then the audit log says to Adam that the action failed, and not with which error
      And Olive reads the error

    @integration
    Scenario: PP45e A row that only names the project in its details is held to the same
      Given a row whose details name a personal project the row itself is not filed under, of "Acme" or of another organisation
      When "Acme" is closed
      Then the details of that row are blank for everyone but that project's owner
      But while "Acme" is open an overseer reads the row whole where the project is one of "Acme"'s

    @integration
    Scenario: PP45f The security feed of the audit log leaves a private error out
      Given an action in Olive's personal project failed
      And a copy from her project into the shared project "Shop" failed, and only its details name her project
      When "Acme" is closed
      Then the security feed of the audit log says to Adam's, Fay's key and to a key with no user that each failed, and not with which error
      And while "Acme" is open Adam's own key reads each error, and Fay's and a key with no user still do not

  Rule: A person's keys stay theirs

    # Hugo is a member with a grant on the team of a personal project whose owner is not clear.

    @unit
    Scenario: PP07 Only its person rotates a key once personal projects are closed
      When "Acme" is closed
      And Adam rotates the key of Olive, who owns a personal project
      Then he is refused with "Only its owner can rotate this key. You can revoke it."
      And her secret still works, and she can rotate the key herself
      But Adam can still rotate a key of nobody, or of someone who owns no personal project

    @unit
    Scenario: PP07c With overseer access on, still only its person rotates a key
      When "Acme" is open
      Then Adam is refused to rotate Olive's key, as while it is closed

    @unit
    Scenario: PP07d The key of a person with the right is rotated by that person alone
      Given a key whose person holds the right, whoever made the key
      Then whatever the switch says, Adam is refused to rotate it and its secret still works
      And its person can rotate it

    @unit
    Scenario: PP07f A key of someone suspended keeps the right it will have again
      Given the person of a key holds the right and is suspended
      Then the key looks inside nothing by the right
      But it would again once she is back, so Adam is still refused to rotate it

    @unit
    Scenario: PP07g A key whose person no longer has the right is rotated as any other
      Given the right of a key's person was taken away, or has ended
      Then Adam can rotate the key as he could any other, and it looks inside only what its person may without the right

    @unit
    Scenario: PP07e An admin can always revoke a key
      Then whatever the switch says, Adam can revoke the keys of Olive and Vera, and they stop working

    @unit
    Scenario: PP08 Only its owner sends a personal project's gateway key elsewhere
      Given a gateway key that traces to Olive's personal project
      When "Acme" is closed
      Then Adam, Ada and a key an admin made for Olive are each refused to change its trace project, scopes, guardrails, routing, providers, provider credential or use of LangWatch models
      And Olive, and her own key, can change each

    @unit
    Scenario: PP08b Where the owner is not clear, a grant on the project decides
      Given a gateway key of a personal project with no owner on record
      When "Acme" is closed
      Then Adam and Ada are each refused to change where its calls go
      And Hugo, whose grant carries every view, can change it

    @unit
    Scenario: PP08c An admin still names, limits and stops the key
      When "Acme" is closed
      Then Adam can rename Olive's gateway key, change its budget and limits, and disable and enable it
      And sending back where its calls go, unchanged, is no change
      And whoever may update the gateway key of a shared project can change all of it

    @unit
    Scenario: PP08e A gateway key scoped to a personal team follows the same rule
      Given a gateway key scoped to the team of Olive's personal project
      When "Acme" is closed
      Then Adam, Ada and the project's legacy key are refused to change where its calls go
      And Olive, and her own key, can change it
      And the answers are the same while "Acme" is open

    @unit
    Scenario: PP08d With overseer access on, still only its owner sends the key elsewhere
      When "Acme" is open
      Then Adam, and the project's legacy key, are refused as in PP08, and Adam can do what PP08c says

    @integration
    Scenario: PP13 A closed personal project's legacy project key only sends
      When "Acme" is closed
      And the legacy project key of Olive's project sends a trace
      Then the trace is accepted
      But the same key is refused every route that reads, writes or only identifies the caller
      And the one exception is `POST /api/auth/validate`, which answers the project's slug and nothing from inside, for SDKs check there a key that may still send
      And the hosted MCP endpoint opens no session for it, and every health probe but the collector's refuses it
      And this holds whatever scope flags the project is on

    @integration
    Scenario: PP13b With overseer access on, the legacy project key still only sends
      When "Acme" is open
      Then the key sends a trace, and is refused as in PP13, for it names nobody

  Rule: The words on screens match what the reader may do

    # The page of a closed project, the banner and the person page: admin-trace-access.feature.

    @unit
    Scenario: PP50 The screens learn what they may say without looking inside
      When Olive, Adam or Ada asks what holds for a personal project in each state
      Then the answer says whether admins are closed out, and whether that project is closed to the asker
      And while "Acme" is open no project is said to be closed to an overseer
      And a project of another organisation, or none at all, is answered as not closed
      And asking is no look: it reads nothing inside, and records nothing

    # Fay has a custom role on the whole organisation, Hugo a grant on Olive's project, Mia neither.
    @unit
    Scenario: PP50c Only someone who would otherwise be let in is told that a project is closed
      When "Acme" is closed
      Then Adam, Fay and Hugo are told that Olive's project is closed to them, asked by its id or by its address
      And Mia is answered exactly as about a project that does not exist
      And a reader of the Governance pages, which name each person's project, is told by its id alone
      When "Acme" is open
      Then Fay and Hugo are told so still, and Adam is not

    @integration
    Scenario: PP50d The bars around a closed project's page ask for nothing of it
      Given "Acme" is closed
      When Adam opens a page of Olive's personal project
      Then the annotation count and whether workflows exist are never asked for, not even while the answer is awaited
      And neither is anything quick search lists
      When "Acme" is open
      Then both are asked for on Adam's page, as on any project

    @integration
    Scenario: PP51 Making a key for a member says what it won't open
      Given "Acme" is closed, or open
      When Adam makes a key and picks Olive as its user
      Then he reads "This key won't open their personal project. They can create one themselves."
      And he does not read it for a key of his own, or for a service key

    # What the server answers the card is query-params.feature, QP09g.
    @unit
    Scenario: PP20 A shared board says nothing of a closed project a widget names
      Given "Acme" is closed, and Olive shares a board with a widget on her personal project
      When Adam opens the board and the widget's query is answered with "project not found"
      Then that card alone says he can't read a project the widget uses
      And it holds neither her numbers nor her project's name

    @unit
    Scenario: PP52 Rotating a member's key says who can
      When the server refuses Adam the rotation because the key's owner alone may do it
      Then he reads "Only its owner can rotate this key" and "You can revoke it."

    @integration
    Scenario: PP53 An empty view over all personal projects says that they are private
      Given an aggregate project over all personal projects, with no traces to show Adam
      When "Acme" is closed
      Then its Trace Explorer reads "Personal projects are private in this organization"
      And with a filter on, it says that nothing matches, and that sentence below it
      When "Acme" is open
      Then the sentence is not there for Adam

    @unit
    Scenario: PP54 The public privacy page says who can look
      When someone reads the coding agents privacy page
      Then it says that nobody else can look inside a personal project unless the organisation has overseer access
      And that overseer access is off by default, that LangWatch turns it on, and that administrators and people named by them can then look
      And that they look and change nothing, and that no other role or access opens it
      And that access given to a project works in a personal project only where no owner is clear
      And that each look by an overseer is recorded, and that the owner sees it
      And it does not say that members can read the audit log, nor use the permission's screen name

  Rule: The owner of a personal project sees who looked inside

    # A card on the owner's own page, Coding agents > Personal configuration. What counts as a look,
    # and what is written for one: personal-project-privacy.feature, PP18 to PP21.

    @integration
    Scenario: PP60 The owner sees who looked inside
      Given Vera looked inside Olive's personal project, then Ada with a key, our staff acting as Adam, and Vera in one read of 30 projects
      And Vera has since been removed from "Acme"
      Then whether "Acme" is closed or open, Olive's list has each look, newest first, with who and when
      And it says which was made with a key, and which by LangWatch staff and as whom
      And it needs no paid plan

    @integration
    Scenario: PP60b The owner's list names nobody else's project
      Then nothing Olive is sent names another project or owner, the member of our staff, an email address, or how the look was allowed

    @integration
    Scenario: PP60c Only the owner reads the list
      Then Adam, Vera, Ada and Mia are refused Olive's list, and Olive is refused Adam's
      And a shared project, and one that does not exist, are refused alike

    @integration
    Scenario: PP60e The list stops at 50 looks and 90 days
      Given more than 50 looks, or one older than 90 days
      Then the list holds the newest 50, and none older than 90 days

    @integration
    Scenario: PP60f The card on the owner's own page
      When Olive opens her personal configuration
      Then the card names each look: "Vera", "Ada, with a key", "LangWatch staff, acting as Adam"
      And with no looks it reads "No overseer has looked."
      And when the list cannot be read it says that, and not that no overseer has looked

  Rule: The feeds of an organisation say that something is there, not what is in it

    # An agent's details: its description, instructions, model, tools, endpoints and labels.
    # Fay is not an admin: her custom role lets her read the registry and the security feed.

    @integration
    Scenario: PP09 The registry shows that a private agent exists, and not what it does
      Given Olive's personal project has an agent whose instructions hold "the heron lands at noon"
      When "Acme" is closed
      Then the registry's list, entry, versions, change feed and ARD manifest, and the Agents page, show Adam, Ada, Fay and a key with no user the agent's name, owner and status
      And none of them holds its details
      And an ARD search for a word of its instructions finds nothing
      And a key an admin made for Olive is shown no more than theirs
      And Olive, and her own key, read all of it

    @integration
    Scenario: PP09b The Agents page says that details are hidden
      When the Agents page lists an agent whose details are hidden from the reader
      Then the row and the card read "Details hidden", and not that there is no data
      And they say that the agent is in a personal project and that only its owner can see its details

    @unit
    Scenario: PP09c A webhook never carries the details of a closed personal project's agent
      When "Acme" is closed
      And Olive's agent changes, and is then stopped
      Then each webhook carries its name, owner and status, and none of its details
      And closing the organisation adds no registry event and changes no stored entry

    @integration
    Scenario: PP10 The security feed of traces leaves closed personal projects out
      When "Acme" is closed
      And Adam's, Ada's, Fay's key, or a key with no user, reads the project traces stream to its end
      Then no event comes from Olive's project
      And a request that names her project is refused as an unknown project is
      And her own key reads its events

    @unit
    Scenario: PP11 The email about a paused monitor quotes its error to the owner alone
      Given a monitor in Olive's project pauses itself after an error that holds "the heron lands at noon"
      When "Acme" is closed
      Then each admin is emailed the monitor, its project and the failure rate, and that the error is left out
      And Olive is emailed the same with the error, once, also when she is an admin
      And where the owner is not clear, nobody is sent the error

    @unit
    Scenario: PP11b With overseer access on, the email still quotes the error to the owner alone
      When "Acme" is open
      Then the emails are those of PP11, for reading an email leaves no record of a look

    @integration
    Scenario: PP41c With overseer access on, an overseer reads each of them whole, and a webhook carries none
      When "Acme" is open
      Then Adam, and his own key, read every detail of Olive's agent in the registry, and the traces of her project in the security feed
      And Fay, and a key with no user, read what they read while it is closed
      And a webhook carries no details of the agent, for nobody in particular reads it

  Rule: A live stream lasts as long as the access that opened it

    # A live stream is the connection an open page is told of changes through. Its access is asked
    # again about every two minutes, for every project and every stream the pages open.

    @unit
    Scenario: PP61 A live stream ends soon after its reader may no longer look
      Given Adam's page has a live stream of Olive's personal project open
      When overseer access is turned off, or what let him in is taken away
      Then the stream ends within 5 minutes and shows nothing more
      And the streams of everyone who may still look go on, whatever the switch says

    @unit
    Scenario: PP61b A live stream outlasts a check that cannot be made
      When the access of an open stream cannot be checked
      Then the stream goes on, and its access is asked again at the next turn
      And a stream whose reader lost access ends once a check can be made

    @unit
    Scenario: PP61c Staying on a page is not a new look
      Given a stream whose opening was recorded as a look
      When its access is asked again
      Then no further look is recorded for it
      And a member of our staff acting as the reader is named as when the stream was opened

    @unit
    Scenario: PP61d A page whose stream was ended does not open it again by itself
      When a page's stream is ended because its reader lost access
      Then the page opens no other in its place

    # An agent that runs on somebody's machine keeps a connection open and is sent its calls there.

    @unit
    Scenario: PP61e An agent's open connection is sent no call once its access has ended
      Given an agent connected to a project with a key
      When the key loses its access to that project
      Then within 2 minutes the agent is sent no further call, is told why, and is disconnected
      And a connection whose key still has access goes on and is sent its calls

    @unit
    Scenario: PP61f An agent's open connection outlasts a check that cannot be made
      When the access of an agent's open connection cannot be checked
      Then the connection goes on, and its access is asked again later

  Rule: What stands behind the permissions an admin keeps follows the project

    # An admin keeps budgets, keys, members, the audit log and erasure, and no setting of the project.
    # Hugo is a member with a grant on the team of a personal project whose owner is not clear.

    @integration
    Scenario: PP56 Running a closed personal project never touches what is inside
      When "Acme" is closed
      And Adam, Ada or Vera creates, updates or replaces an agent in Olive's project, uploads, confirms or deletes a file, pins or unpins her trace, or archives, restores or erases one
      Then each is refused and nothing stored changes
      And Olive, and her own key, can do each

    @unit
    Scenario: PP13c A route that asks only for a kept permission is reviewed first
      Given the list of routes that name a permission an admin keeps, each with why it shows nothing from inside
      When a route that names one is added and is not on the list
      Then the check fails and names that route

    @integration
    Scenario: PP40 A route that touches what is inside asks for a view permission too
      When "Acme" is closed
      Then in Olive's project whoever cannot see inside is refused creating an agent, uploading a file, pinning a trace, and archiving, restoring or erasing chosen ones
      And in the shared project "Shop" each route asks its own permission alone

    @integration
    Scenario: PP40b With overseer access on, those routes still let in the owner alone
      When "Acme" is open
      Then in Olive's project each of those routes refuses Adam, Ada and Vera, and lets Olive through

    @integration
    Scenario: PP10b A file asked for by its id follows the rule for the key
      When "Acme" is closed
      And a key asks for a file of Olive's project by its id
      Then her own key gets it
      And a key an overseer made for themselves gets it only while "Acme" is open, and the look is recorded
      And every other key is refused, with a user or without, the project's old key included

    @integration
    Scenario: PP10c With overseer access on, an overseer's own key reads its files and no other does
      When "Acme" is open
      Then Olive's own key and an overseer's own key get the files of her project
      And every other key is refused, with a user or without, the project's old key included

    @unit
    Scenario: PP10d A file read that must be recorded is refused when it cannot be
      Given the record of a look by the right cannot be written
      When a key whose person holds the right asks for a file of Olive's project
      Then the read fails and no byte is sent

    @integration
    Scenario: PP47 Only the owner decides where her prompts go
      When "Acme" is closed
      Then on Olive's project and its team Adam, Ada, Vera and a key that is not her own are each refused to save or delete a model provider or a default model
      And they are refused to sign in to Codex for it, to set its Codex defaults and to check a key or an address in it
      And the refusal says "Only its owner can change the model settings of a personal project."
      And Olive can do each
      And where the owner is not clear, Hugo can by his grant on the project, and an admin cannot
      And in a shared project the permission alone still decides

    @integration
    Scenario: PP47b With overseer access on, still only the owner changes the model settings
      When "Acme" is open
      Then Adam, Ada and Vera are refused each change of PP47, and Olive can do each

    @integration
    Scenario: PP48 Only the owner's own links open her traces
      Given a trace of Olive's with a public link she made, one Adam made and one with no maker on record
      When "Acme" is closed
      Then only hers opens, for a visitor and for a signed-in member
      And the other two answer as a missing link does, and serve no picture of the trace
      And only she can pin or unpin the trace
      And a link Adam made in the shared project "Shop" opens

    @integration
    Scenario: PP48b With overseer access on, still only the owner's links open
      When "Acme" is open
      Then only Olive's link opens, and Adam is refused to pin and unpin the trace

    @integration
    Scenario: PP48c A link that would open nothing is not made
      When a trace of Olive's is shared in Adam's name or in nobody's
      Then the share is refused as private to its owner
      And no link, no grant and no pin is written
      And a link of Olive's own is made, and stops opening once the project is no longer hers

    @integration
    Scenario: PP48d Only the owner's own key shares her traces through the API
      When a trace of Olive's is shared through the API
      Then her own key gets a link that opens, for a visitor and for a signed-in member
      And Adam's key, a key Adam made for Olive, a key with no user and the project's old key are refused, and nothing is written

    # The right is one to look: Ada and Vera hold it. A few routes ask only a view permission and yet
    # change the project, so they ask once more.

    @integration
    Scenario: PP55 The right looks inside and changes nothing
      When "Acme" is closed
      Then in Olive's project Adam, Ada and Vera are each refused to save, rename, delete or reorder a view the project shares
      And to add, change or remove a Slack connection of the project
      And to run a prompt in the playground
      And Olive, and her own key, can do each
      But a view that is Vera's alone, her stars and her inbox stay hers to change

    @integration
    Scenario: PP55b With overseer access on, an overseer looks and changes none of these
      When "Acme" is open
      Then in Olive's project Adam, an admin, and Vera, who holds the right, are each refused to save, rename, delete or reorder a view the project shares
      And to add, change or remove a Slack connection of the project
      And to run a prompt in the playground
      And Olive can do each

    @unit
    Scenario: PP55c A route that asks only to look and changes something is reviewed first
      Given the list of routes sent as a change that ask only what the right answers, each with why that is safe
      When such a route is added and is not on the list
      Then the check fails and names that route

    # What the routes do once an admin is let through: personal-project-privacy.feature, PP04 to PP04c.

    @unit
    Scenario: PP57 An admin keeps what works from outside a personal project
      Then whatever the switch says, Adam holds on Olive's project what is asked to change its budget and to erase a person's traces
      And he holds on "Acme" what is asked to filter the audit log and to remove a member
      And a key with no user can still send a trace into Olive's project

    @unit
    Scenario: PP57b An overseer changes no setting of a personal project
      Then whatever the switch says, Adam, Ada, Vera and a key that is not Olive's own hold neither "project:update" nor "project:manage" on her project
      And Olive holds both
      And no route that changes only a project's own settings asks for a permission an admin keeps
      # A rule set on the organisation or on a team still applies to the project.

    @unit
    Scenario: PP58 Only the owner sets up an automation in a closed personal project
      When "Acme" is closed
      Then in Olive's project Adam, Ada and Vera are each refused the permission to create, change, switch on or delete an automation, and Olive is not
      And every such route asks for one of those permissions, in the app, by REST and through Slack

    @unit
    Scenario: PP58b With overseer access on, still only the owner sets up automations
      When "Acme" is open
      Then in Olive's project Adam, Ada and Vera hold no permission to create, change, switch on or delete an automation

    @unit
    Scenario: PP62 In somebody else's personal project an overseer reads as a Viewer
      Given a data privacy rule that shows trace input to Admins only, on every project of "Acme"
      When "Acme" is open
      Then in Olive's project Adam reads the output of a trace, and a placeholder where its input is
      And in the shared project "Shop" Adam reads the input too
      And Olive reads the input of her own trace, by her Admin role on her own project
      And LangWatchQL answers each of them the same way
