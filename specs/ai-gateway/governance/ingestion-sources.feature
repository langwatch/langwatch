Feature: IngestionSource — admin configuration of cross-platform feeds
  An IngestionSource is the configuration unit that connects a closed
  SaaS platform's audit / OTel / S3 stream to LangWatch's Activity
  Monitor. One source = one platform fleet (e.g. "Acme Cowork" or
  "Acme Workato production"). The admin configures the connection
  once per platform; the runtime then ingests events on whatever
  cadence the source supports (push for OTel/webhook/S3, pull for
  poll-based admin APIs).

  This spec covers the user-facing CRUD + the per-source-type setup
  forms. The protocol-level contract (event schema, auth) lives in
  activity-monitor.feature and architecture.md.

  Background:
    Given the org admin is signed in as a member of "acme-corp"
    And the governance preview flag is enabled for acme-corp
    And the admin has governance:view permission
    And the admin has ingestionSources:manage permission

  Scenario: Admin lands on the IngestionSources index
    When the admin navigates to "/governance/inventory?tab=sources"
    Then one table shows every configured source with: name, source type,
      protocol, delivery, status, last event timestamp
    And each row links to a per-source detail page with health metrics
    And the "Connectors" header above the table has an "Add source"
      button surfacing all supported types

  @integration
  Scenario: The sources table shows delivery as a column
    Given a real-time source "Workato prod", a real-time source "Agents
      OpenTelemetry" and a scheduled source "Anthropic spend" polling hourly
    When the admin opens the Sources tab
    Then the sources sit in one table, the real-time ones first and each
      group by name: "Agents OpenTelemetry", "Workato prod", "Anthropic spend"
    And each row's Delivery cell reads "Real-time" or "Scheduled" in place
      of the two group sections the page used to draw
    And a scheduled source's Protocol cell reads its cadence in a few words,
      "Hourly", under the protocol chip
    And the header reads the real counts: "3 sources · 1 active"

  @integration
  Scenario: Row actions live in the overflow menu
    Given a real-time source and a scheduled source
    When the admin opens a real-time source's row actions
    Then the menu offers Edit, Rotate secret and Archive
    And a scheduled source's menu offers Edit and Archive, no secret to rotate
    And a viewer without ingestionSources:manage sees no row actions at all

  @integration
  Scenario: Archiving from the row asks the same question the detail page asks
    Given a source in the table
    When the admin picks Archive from its row actions
    Then they are asked to confirm, and the question names the source and
      says historical events stay readable
    And declining leaves the source as it was
    And confirming archives it
    # The detail page has asked this since it was built. The table's menu
    # item archived on the first click, so the same action cost one click
    # on one screen and two on the other, and the cheaper one was the one
    # with no way back.

  @integration
  Scenario: Add source menu lists every type by vendor, grouped in plain language
    When the admin clicks "Add source"
    Then a menu opens listing every supported source type with its vendor logo
    And the types sit under exactly two group headings: "Real-time streams"
      for sources that send events to LangWatch as they happen, and
      "Synced on a schedule" for sources LangWatch fetches on a cadence,
      including cloud-storage audit drops
    And no group heading shows the internal mode words push, pull, or s3
    And menu items no longer carry a technical mode suffix such as "· push"
      (a service name inside a type's own label, like "Custom S3 audit log",
      is not a mode word)

  @integration
  Scenario: A type is named after the product, not after what it returns
    When the admin opens the "Add source" menu
    Then the Anthropic entry reads "Anthropic Admin API"
    And it does not list in its own name the reports it can pull
    # The old label was "Anthropic Admin API (usage & cost)". A menu is for
    # picking a product, and the parenthetical answered a question the
    # composer asks two fields later — where the admin can actually choose.

  @integration
  Scenario: Non-enterprise plans see locked source types they cannot pick
    Given the org is on a non-enterprise plan
    When the admin opens the "Add source" menu
    Then every source type beyond Generic OpenTelemetry is visible but locked
    And each locked entry says it needs an Enterprise plan
    And picking a locked entry does not open the composer

  # --- Types that are defined but must not be offered ---

  @unit
  Scenario: A source type nothing reads can no longer be chosen
    Given a source type whose data path was never finished
    When the admin opens the "Add source" menu on any plan
    Then that type is not offered
    And its blurb says the source is not available rather than describing
      a fetch it cannot perform
    # Not locked, offered-but-locked is a sales message about what an
    # Enterprise plan unlocks, and a source that cannot deliver data is not
    # something to sell. The OpenAI Enterprise Compliance type is hidden this
    # way: an admin who picked it got a source that stayed silent. The Claude
    # one was hidden for the same reason and is no longer in this case — its
    # workspace key reaches the adapter now — so it stays out of the picker
    # on a different footing, described below.

  @unit
  Scenario: Sources already configured on an unread type still display
    Given an ingestion source already configured on one of those types
    When an admin opens the inventory
    Then that source still shows its name and vendor mark rather than a blank
    # Which is why the entry is hidden rather than deleted: the label map is
    # built from the same list and read without a fallback.

  @unit
  Scenario: The composer and the menu share one plan gate
    Given the org is on a non-enterprise plan
    Then the only source type the gate allows is Generic OpenTelemetry
    And the gate never locks Generic OpenTelemetry on any plan
    And both the Add source menu and the composer derive from that one gate,
      so a locked type is unreachable through either

  @integration
  Scenario: Picking a type opens the composer committed to it
    When the admin picks "Databricks AI/BI Genie" from the Add source menu
    Then the composer opens showing the Databricks logo and name as a fixed header
    And the composer offers no source-type dropdown
    And the composer starts from a blank configuration for the picked type,
      even when a different type was being composed moments before

  Rule: The two fields every source shares ask for the same thing the same way

    @integration
    Scenario: The description field asks for a description
      When the admin opens the composer for any source type
      Then the empty description field reads "Description for this source"
      And the empty display name field reads "Display name for this source"
      # The description used to prompt "What this fleet covers + who owns it",
      # which asked for two particular facts and used a word ("fleet") that
      # appears nowhere else the admin can see. The two fields sit on top of
      # each other and now ask in the same shape.

  Rule: A scheduled source proposes how far back to read, in plain words

    A new source with no history is worth almost nothing on the day it is
    added, so the form proposes a start rather than leaving it empty. The
    proposal is per source type, because providers differ in how far back
    they will serve. Both are declared in one table beside the cadence
    defaults, so the proposal and any copy describing it read one source.

    @unit
    Scenario: The field asks when to start reading, not for a backfill start
      When the admin looks at the field on an OpenAI Admin source
      Then it is labelled "Read history from"
      And the hint says this is the first day we read data for
      And that later runs continue forward from where the last one stopped
      And that clearing it reads only the last few days
      And it still notes that spend broken down by API key is only available
        from December 2025 onward, with earlier days still read and still
        naming the person

    @unit
    Scenario: A new OpenAI source proposes a year of history
      When the admin opens the composer on the OpenAI Admin type
      Then the field holds midnight UTC one year before today
      # The provider serves four years back, so a year is a deliberate choice
      # rather than a limit: enough to show a year-on-year trend on day one
      # without a first run that reads four years of days.

    @unit
    Scenario: Editing an existing source shows what it holds
      Given an OpenAI Admin source was saved reading history from a
        particular day
      When the admin opens it to edit
      Then the field shows that day
      And it is not replaced by one year before today

    @unit
    Scenario: Clearing the proposal still means the adapter's own default
      When the admin clears the field on a new source and creates it
      Then the stored configuration carries no start date
      And the adapter's own default decides how far back the first run reads

  Rule: The edit drawer names the source it is editing

    @integration
    Scenario: The edit title names the provider and shows its logo
      When the admin opens an "Anthropic Admin API" source for editing
      Then the drawer title reads "Edit Anthropic Admin API"
      And the provider's logo sits beside it
      And the same is true for every other source type, each naming its own
      # The title used to read "Edit source" for all of them. An admin who
      # reached the drawer from a row, a detail page or a browser tab had
      # nothing in the header telling them which source they were changing.

    @integration
    Scenario: An unrecognised source type still gets a title
      Given a source whose type the composer has no entry for
      When the admin opens it for editing
      Then the drawer title reads "Edit source"

  Rule: The edit drawer opened by address knows who may edit and what it edits
    # The drawer opens from `?drawer.open=editIngestionSource&drawer.sourceId=<id>`,
    # so a shared link, a restored tab or a stale bookmark can open it for a
    # reader who may not edit, before the list has answered, or for a source
    # that is gone. Each of those used to render a form the server refused, or
    # nothing at all while the address still said the drawer was open.

    @integration
    Scenario: A reader without the manage grant is told why instead of shown the edit form
      Given a reader holding "ingestionSources:view" but not "ingestionSources:manage"
      When the reader opens the edit address of a source
      Then the drawer opens and names the "ingestionSources:manage" grant
      And no edit field and no Save changes action is offered
      And the source list is not read for the drawer

    @integration
    Scenario: The edit drawer says it is loading while the source is read
      Given the admin's session or the organization's source list has not answered yet
      When the admin opens the edit address of a source
      Then the drawer opens in its loading state
      And no Save changes action and no missing-grant notice is shown yet

    @integration
    Scenario: An edit address naming an unknown source says so and can be closed
      Given the organization's source list holds no source with the address's id
      When the admin opens that edit address
      Then the drawer says the source isn't in the organization's list
      And closing it closes the drawer and clears the address

    @integration
    Scenario: A failed source read in the edit drawer shows the failure and a retry
      Given the organization's source list read fails
      When the admin opens the edit address of a source
      Then the drawer shows that the source could not be loaded, with Try again
      And it does not claim the source is missing

    @integration
    Scenario: A manager opening the edit address gets the source's edit form
      Given the organization's source list holds the address's source
      When the admin opens that edit address
      Then the drawer shows that source's edit form with Save changes

  Rule: The source drawers and the once-shown secret keep their controls

    @integration
    Scenario: The source drawers keep Cancel and say why Save is off
      When the admin opens the Add or Edit drawer
      Then the provider's logo is decorative and the title names the source
      And the footer has Cancel, which closes the drawer once
      And the primary action is off with a reason while the display name is blank

    @integration
    Scenario: The once-shown secret ignores an outside click but closes by X or Escape
      Given a new source's secret is shown
      When the admin clicks outside the dialog
      Then the dialog stays open
      And the X closes it, and so does Escape
      And "I've saved it" closes it

    @integration
    Scenario: The secret dialog leads to the source page
      Given a new source's secret is shown
      When the admin chooses "View source page"
      Then the admin goes to that source's page

    @unit
    Scenario: The test command survives an apostrophe in the source name
      Given a new push source named "O'Brien's laptop"
      When its once-shown secret offers the test command
      Then the command's body is one shell argument holding that name

    @unit
    Scenario: The Claude Code setup turns on the spans its session cost is computed from
      Given a new Claude Code source
      When its once-shown secret offers the shell setup
      Then the setup sets CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1 beside CLAUDE_CODE_ENABLE_TELEMETRY=1

  Rule: Notes about why a field is locked sit behind the title, not above the fields

    @integration
    Scenario: The locked-field notes move behind an information marker
      Given an Anthropic Admin API source that has already pulled
      When the admin opens it for editing
      Then the note explaining that the report is fixed once a source has
        pulled is not a paragraph under the fields
      And it is reachable from an information marker beside the drawer title
      # Same rule the create drawer's prerequisites already follow: three
      # paragraphs of explanation printed in the body push the fields they
      # describe below the fold, and are scrolled past by everyone who read
      # them once. See dev/docs/best_practices/copywriting.md.

    @integration
    Scenario: A pulled usage source carries the two notes that apply to it
      Given an Anthropic Admin API source on the usage report that has
        already pulled
      When the admin opens it for editing
      Then the marker carries the note that the report is fixed and the note
        that the start date is fixed
      And it does not carry the note about restating cost history

    @integration
    Scenario: A pulled cost source carries a different two
      Given an Anthropic Admin API source on the cost report that has
        already pulled
      When the admin opens it for editing
      Then the marker carries the note that the report is fixed and the note
        that moving the start re-reads and restates cost history
      And it does not say the start date is fixed, because on a cost source
        it is not: moving it is the deliberate lever for repairing figures
      # The three notes never all apply at once. A fixed start and a start
      # worth moving are the two halves of one condition, and which half an
      # admin sees is decided by the report.

    @integration
    Scenario: A source with nothing locked shows no marker at all
      Given an Anthropic Admin API source that has never pulled
      When the admin opens it for editing
      Then no information marker appears beside the drawer title
      # An empty marker is a promise of an explanation that is not there.

  Rule: The Genie composer leads with the credential that survives a schedule

    Databricks expires pasted workspace tokens about an hour after issuing
    them, so a token-backed scheduled source dies by the next morning. The
    service principal (client id + secret) signs itself in at the start of
    every run. The form therefore presents client id + secret as the way
    in, and demotes the token — together with the tuning fields most
    admins never touch — into a collapsed "Advanced" group.

    @integration
    Scenario: Genie setup asks for the service principal first
      When the admin picks "Databricks AI/BI Genie" from the Add source menu
      Then the form asks for the workspace URL, the service principal
        client ID, and the service principal secret, in that order
      And the workspace token, Genie space IDs, and SQL warehouse ID
        are not visible until the admin expands "Advanced"

    @integration
    Scenario: Advanced options stay collapsed and never block create
      When the admin fills a display name, the workspace URL, client ID,
        and secret, leaving "Advanced" closed
      Then the source can be created
      And the create request carries an empty space list, which the
        space IDs hint explains covers every space the credential can see

    @unit
    Scenario: Field hints name their fields instead of pointing at them
      Then every Genie field hint that mentions another field names it,
        and none locates one as "above" or "below"

  Rule: Every scheduled source states its cadence in plain language

    The raw five-field cron input assumed the admin speaks cron. The
    composer instead offers a "Cadence" section with a friendly picker;
    cron editing remains behind an explicit toggle for the admins who
    want it.

    @integration
    Scenario: The Cadence section opens on a friendly picker, prefilled
      When the admin composes any pull-mode source
      Then a section titled "Cadence" shows a frequency picker, not a
        cron text box
      And the picker arrives prefilled with that source's recommended
        schedule (for example "every 15 minutes")
      And nothing under the picker restates the schedule it is already
        showing; the explanation sits behind the (i) beside the heading

    @unit
    Scenario: The picker speaks every recommended schedule
      Then each pull source's recommended schedule round-trips through
        the friendly picker without falling back to cron editing

    @integration
    Scenario: Leaving the cadence untouched keeps the recommended schedule
      When the admin creates a pull-mode source without touching Cadence
      Then the create request carries that source's recommended schedule
        (a saved schedule of "none" would mean the source never runs)

    @integration
    Scenario: Picking a cadence saves exactly that schedule
      When the admin changes the cadence to hourly
      Then the create request carries the matching schedule everywhere
        the schedule travels, including inside the source's pull settings
      And the picker itself is the feedback, so there is no second
        sentence to keep in step with it

    @integration
    Scenario: Cron editing is still there for schedules the picker cannot say
      When the admin turns on "Edit as a cron expression"
      And types a cron the friendly picker cannot express
      Then the value is kept as typed, not clobbered by picker defaults
      And a cron that can never run shows a plain-language message next
        to the input, and the create button refuses until it is fixed
      And the typed cron is read back in plain words, because five cron
        fields say nothing on their own the way the picker does

    @integration
    Scenario: Cadence and destination both sit behind Advanced
      Given the admin composes a pull-mode source that carries
        conversations
      Then neither the cadence nor the destination picker is visible
        until the admin expands "Advanced", leaving the form asking only
        for what creating a source actually requires
      And both are in that one group rather than one each, so there is
        no guessing which "Advanced" holds the thing they came for
      And a source type that declares no advanced settings of its own
        still offers the group, so what it does have stays reachable
      And a source type with neither a schedule nor conversations to
        route offers no group at all, rather than one opening on nothing
      And closing and reopening the group gives both back unchanged,
        because the drawer holds them rather than the group
      And the edit drawer places them the same way

  Rule: A conversation source names the project its conversations land in

    Some sources pull conversations, not counts. Those conversations can
    be read in the trace explorer, but only once an admin says which
    project they land in — the source ships with no destination and
    routes nothing until then.

    The choice carries three consequences the admin cannot discover any
    other way, so the drawer states all three where the choice is made —
    behind the (i) beside the label, one click from the picker rather
    than as a stack of paragraphs under it, which is a wall of grey text
    an admin scrolls past. The three: the destination project's own
    redaction policy governs what is stored; only conversations from the
    last 31 days arrive, so a thread that started earlier shows only its
    recent turns; and a destination that is later archived or deleted
    stops receiving conversations instead of failing the source or
    landing them elsewhere.

    The picker itself sits behind "Advanced" with the cadence, because a
    source with no destination ingests perfectly well — it simply routes
    no conversations onward until someone says where. Which means the
    two notices that describe the state of the choice, that none is set
    yet and that the one stored has since been archived, sit behind the
    group with it: they are what the admin needs the moment they go
    looking, not a reason to put the control in front of someone who
    came to add a source.

    Sources that pull counts rather than conversations are offered no
    destination at all — a control that changed nothing would be worse
    than its absence.

    @integration
    Scenario: The composer of a conversation source offers a destination
      When the admin picks "Databricks AI/BI Genie" from the Add source menu
      And expands "Advanced"
      Then the composer offers a picker for the project its conversations
        land in, listing only projects of this organization
      And the picker starts empty, because where another team's
        conversations become readable is never a default

    @integration
    Scenario: The destination states its three consequences behind its (i)
      Given the admin is composing a "Databricks AI/BI Genie" source
      When they open the (i) beside the destination label
      Then it says the destination project's data-privacy policy governs
        what is stored
      And it says conversations from the last 31 days arrive, and that a
        conversation that started earlier shows only its recent turns
      And it says a destination that is archived or deleted stops
        receiving conversations
      And none of the three is also stacked as a paragraph under the
        picker

    @integration
    Scenario: A source created without a destination routes nothing
      When the admin creates a "Databricks AI/BI Genie" source without
        picking a destination
      Then the source is created
      And the picker said, where it sits, that its conversations would
        not be readable in the explorer until a destination is set

    @integration
    Scenario: The drawer names the destination once one is picked
      The field tooltips already say what the silent default means, so
      the drawer stays quiet until there is a choice to confirm — a
      standing warning above the fold was noise beside them.

      Given the admin is composing a "Databricks AI/BI Genie" source and
        has not expanded "Advanced"
      Then the drawer shows no destination line yet
      When they expand "Advanced" and pick a destination
      Then a line names the project the conversations will land in
      And a source type that pulls counts rather than conversations shows
        no such line, because it routes none

    @integration
    Scenario: The edit drawer changes a destination and says history stays
      Given a "Databricks AI/BI Genie" source already lands in "Analytics"
      When the admin opens the source for editing and expands "Advanced"
      Then the destination picker shows "Analytics"
      And the (i) says conversations already routed stay where they are,
        which it does not say while composing a source that has routed
        none
      When they change it to "Support" and save
      Then the update carries "Support" as the destination

    @integration
    Scenario: A source that pulls counts is offered no destination
      When the admin composes an "Anthropic Admin API" source,
        which pulls usage totals rather than conversations
      Then no destination picker appears in the drawer
      And the same is true when editing it

    @integration
    Scenario: An archived destination is named as archived, not as absent
      Given a "Databricks AI/BI Genie" source lands in a project that has
        since been archived
      When the admin opens the source for editing and expands "Advanced"
      Then the drawer says that destination is archived and that
        conversations are no longer being routed there
      And it still offers the picker, so the admin can repoint the source
        rather than being told routing stopped and given no way to restart it
      And the picker being empty does not read as "never configured",
        because the archived destination is named right above it
      When they pick "Support" as the replacement destination
      Then the picker shows "Support"
      And the archived warning is gone, because it described the destination
        they have just replaced rather than the one now on screen

    @integration
    Scenario: A destination the admin cannot see is not called archived
      Given a "Databricks AI/BI Genie" source lands in a live project that
        belongs to a team this admin is not on
      When the admin opens the source for editing
      Then the drawer does not say that destination is archived, so nobody
        is sent to restore a project that was never gone

    @unit
    Scenario: The picker cannot offer a project of another organization
      When the admin opens the destination picker
      Then it lists only live projects of this organization
      And a destination outside it, reaching the API by any other route,
        is refused at write time with the destination named as the reason

  Rule: A source routes only the events it recognises as its own conversations

    The destination picker is offered only to sources that carry
    conversations, but the destination itself is an ordinary stored
    setting, and nothing at the moment it is written checks what kind of
    source it was written on. So the run cannot treat the picker as the
    only way a destination arrives. It decides for itself, per source,
    which of that source's events are conversations, and routes nothing
    else.

    This is what keeps a source that pulls counts from turning billing
    rows into readable conversations if a destination reaches it by some
    other route. Such a source has no conversation events at all, so the
    honest outcome is that nothing is routed — not that its totals are
    rendered as though someone had said them.

    Each source also names the agent that answered, and states which
    source the conversation came from. Both travel with the conversation
    rather than being assumed, because a second source reusing the first
    one's labels would file its conversations under a product the
    customer does not have.

    The agent name is an identity, not a model anyone is billed for, and
    a source may only name an agent from the set the platform knows. It
    cannot supply the name of a real model, because a name that matched
    a price would put a charge on a conversation nobody was charged for.

    @unit
    Scenario: A counts-pulling source with a destination still routes nothing
      Given an "Anthropic Admin API" source has a
        destination project stored on it, which its own drawer never
        offered and nothing on the way in refused
      When a run pulls its usage and cost totals
      Then nothing is routed to that project, because none of those
        totals is a conversation

    @unit
    Scenario: A run routes only the events belonging to its own source
      Given a "Databricks AI/BI Genie" source lands in "Analytics"
      When a run hands over both its questions and events belonging to
        another kind of source
      Then only the Genie questions reach "Analytics"

    The shape a source routes by — which of its events are conversations,
    the agent that answered, where they came from, and the name of the batch
    they arrive in — is supplied per source rather than being Genie's
    constants. Genie is the only source that supplies one today, so no other
    source routes anything in production; what the scenario below fixes is
    that the shape is the source's own and is never inherited, which is what
    a second source will rely on when it arrives.

    Not everything is per-source yet: the individual conversation spans still
    carry Genie's own names and labels whatever the source. That is invisible
    while Genie is the only source routing, and it is what the second source
    has to finish before its conversations can be told apart from Genie's.

    @unit
    Scenario: The conversation shape travels with the source, not with Genie
      Given a second source that supplies its own conversation shape: which
        of its events are conversations, the agent that answered, and where
        they came from
      When a batch is routed by that shape
      Then each conversation names that source as where it came from, and
        that source's agent as what answered — neither of them Genie's
      And a Genie question handed to that shape is not one of its
        conversations, so nothing is routed for it

    @unit
    Scenario: A source cannot name a real model as its agent
      When a source is set up to route conversations
      Then the agent it names must be one the platform already knows
      And a real model's name cannot be used as an agent name, so no
        routed conversation can be given a price by naming one

  @unit
  Scenario: The configured-source list groups under the same two headings
    Given configured sources of push, pull, and s3 modes exist
    When the admin views the list
    Then push-mode sources appear under "Real-time streams"
    And pull-mode and s3-mode sources appear together under "Synced on a schedule"

  # ---------------------------------------------------------------------------
  # Source list — table layout, icons, and protocol column — #7617
  # ---------------------------------------------------------------------------

  @integration @source-list
  Scenario: Each source row shows the vendor icon next to the name
    Given configured sources of different types exist
    When the admin views the source list
    Then each row displays the SourceTypeIconGlyph for its source type
    And the icon sits to the left of the source name

  @integration @source-list
  Scenario: Each source row shows its delivery protocol
    Given configured sources of push, pull, and s3 modes exist
    When the admin views the source list
    Then push sources show the protocol label "OTel push"
    And pull sources show the protocol label "API pull"
    And s3 sources show the protocol label "S3 pull"

  @integration @source-list @pull-source
  Scenario: The rotate-secret button is hidden for non-push sources on the list
    Given a pull-mode source exists
    And a push-mode source exists
    When the admin views the source list
    Then the push source row shows a "Rotate secret" action
    And the pull source row does not show a "Rotate secret" action

  Rule: The list and the source page name two different times differently

    A source shows two timestamps and they are routinely hours apart, both
    correct. The list shows when data last arrived. The source page shows the
    time written on the newest event, which for a report covering a whole day
    is that day's opening minute. Calling both of them "last event" left an
    admin comparing two numbers that never agreed with no way to tell why.

    @integration @source-list
    Scenario: The list says when data last arrived
      Given a source that delivered data on its last run
      When the admin views the source list
      Then the row says when data last arrived
      And the row does not call that the last event

    @integration @source-detail
    Scenario: The source page names the newest event time
      Given a source whose newest event is stamped at the start of its day
      When the admin opens that source page
      Then the tile is named for the newest event time
      And it explains that the time is the one carried on the event, not the
        time it was collected

  @integration @source-detail @pull-source
  Scenario: The rotate-secret button is hidden for non-push sources on the detail page
    Given a pull-mode source exists
    When the admin opens that source's detail page
    Then the page does not show a "Rotate secret" action
    And the Edit and Archive actions remain available

  Scenario Outline: Admin adds a source by type
    When the admin clicks "Add source"
    And they pick "<source_type>"
    Then a setup form prompts them for "<required_fields>"
    And the form explains where each field comes from (with deep links
      to the upstream platform's admin docs)
    And on save the source goes to status="awaiting first event"
    And the form generates the secrets / URLs the admin must paste
      into the upstream platform (e.g. an OTLP URL + bearer token)

    Examples:
      | source_type        | required_fields                                              |
      | otel_generic       | display name, ingestSecret (auto-generated), expected SourceType label |
      | claude_cowork      | display name, OTLP URL hint (read-only), bearer token (auto-generated) |
      | workato            | display name, webhook receiver URL (auto-generated), shared secret    |
      | copilot_studio     | display name, Azure tenant id, app client id, app client secret, polling cadence |
      | openai_compliance  | display name, S3 bucket / prefix, AWS role ARN, polling cadence              |
      | claude_compliance  | display name, workspace API key, polling cadence                              |
      | s3_custom          | display name, bucket / prefix, role ARN, parser DSL                           |

  @unit
  Scenario: The Claude compliance workspace key reaches its adapter as the token it reads
    Given the admin enters a workspace API key on a Claude compliance source
    When the source's pull config is assembled for saving
    Then the key is stored under the encrypted credentials as the token
    And the adapter's frozen request header resolves to that key
    # The form collected the key under a name nothing routed into the
    # credentials, so it was dropped on the way through and every run sent
    # the unresolved template as its header. Every other secret-collecting
    # source type already names its key so the form knows where it goes.

  @unit
  Scenario: Every source type that collects a secret can put it back where its adapter reads it
    Given the source types that collect a secret in their setup form
    Then each of them has a way to reassemble that secret into its pull config
    And none is left out of that check by being hidden from the picker
    # Hiding a type from the picker was how a missing builder was worked
    # around. The check now covers hidden types too, so a builder cannot go
    # missing behind that door again. Whether the type comes back to the
    # picker is a separate call and is not made here: it stays hidden.

  Scenario: Generic OTel passthrough is the simplest setup
    Given the admin picks "Generic OTel" as the source type
    When they enter "Cowork desktop fleet" as the display name
    And submit the form
    Then LangWatch generates an `ingestSecret` token + an OTLP URL like
      `https://<host>/api/ingest/otel/<sourceId>`
    And the admin sees a one-step instruction: "paste these into
      Anthropic Admin Console → Cowork → Telemetry"
    And once the upstream platform begins pushing, events appear in the
      Activity Monitor within 30 seconds

  # Ruled 2026-10-09 alongside the trace door: a failed handoff is retryable,
  # and the resend dedupes the spans the pipeline already took.
  @unit
  Scenario: A span batch whose pipeline handoff fails is answered as retryable
    Given an OTel source pushes a span batch to its OTLP URL
    And the trace pipeline fails to take one of the batch's spans
    When the receiver answers
    Then the batch is answered 503 and marked retryable
    And no event is recorded against the source, so the resend counts once

  Scenario: S3 audit log source with custom parser DSL
    Given a customer's homegrown agent system writes audit logs to S3
    When the admin picks "S3 audit (custom)"
    And they configure: bucket, prefix, role ARN, polling cadence
    And they paste a parser DSL describing how to map log lines to OCSF
      ActivityEvent fields (actor, action, target, timestamp, …)
    Then LangWatch validates the DSL against a sample line they upload
    And the source goes live on the admin's selected cadence
    And errors during parse are surfaced in the source's health page
    And no parse errors silently drop events — they're queued for retry

  Scenario: Per-source detail page shows health
    When the admin clicks an IngestionSource in the index
    Then they see:
      | metric                                                |
      | events ingested in last 24h / 7d / 30d                |
      | parse error rate                                      |
      | last successful poll/push timestamp                   |
      | upstream connection status                            |
      | "Send test event" button (push/webhook sources)       |
      | "Run poll now" button (pull sources)                  |
      | a paginated table of ingested events, newest first    |
    And from this page the admin can rotate the ingestSecret atomically

  Rule: The events table pages through everything the source ever ingested

    Every event the source ever ingested is reachable, not just the
    newest batch. The admin walks pages newest-first; nothing is known
    about how many events exist in total, so the pager promises only
    what it can honour: pages already visited plus the next one, and no
    grand-total line. Order is fixed at newest-first, and there are no
    sort headers and no search box — either would only act on the page
    in hand and quietly lie about the rest.

    Two honesty boundaries the scenarios below pin down: events stamped
    on the same millisecond are never lost to a page cut, up to one
    fetch's worth per millisecond, past which the walk moves on rather
    than looping; and pages once seen do not change — walking back
    shows exactly the rows the admin came from, even while new events
    keep arriving.

    @integration
    Scenario: Events render as a table, newest first
      Given a source has ingested events
      When the admin opens the source's detail page
      Then the events appear as table rows, newest first
      And each row shows when it happened, its type, who acted,
        the action, its target, its cost and its token usage
      And the time reads relatively, with the exact timestamp on hover

    @integration
    Scenario: The table pages through more events than fit at once
      Given a source has ingested more events than one page holds
      When the admin moves to the next page
      Then the following, older events are listed
      And moving back returns to the exact rows they came from,
        re-read from what was already loaded, not from the server

    @integration
    Scenario: Changing rows-per-page starts over from the first page
      Given the admin is a few pages into the events table
      When they pick a different rows-per-page size
      Then the table returns to the first page at the new size

    @integration
    Scenario: A row opens into raw + normalised detail
      When the admin clicks an event row
      Then the row expands to show the normalised event
      And for a pulled event, the raw payload as ingested sits beside it
      And for a pushed event, whose raw body is never stored, the raw
        panel says so instead of sitting silently empty
      And clicking again folds the detail away

    @integration
    Scenario: Events sharing a timestamp are not lost at a page boundary
      Given several events were stamped with the same millisecond
      And fewer of them than the server's single-fetch maximum
      And they straddle a page boundary
      When the admin walks from one page to the next
      Then every one of the tied events appears on exactly one page

    @integration
    Scenario: A failed load is an error, never an empty list
      Given the events request fails
      When the admin views the events section
      Then they see an error message
      And they do NOT see the "no events yet" empty pane

    # The setup instructions used to BE the empty state: four paragraphs, a
    # code block and two links in the page body whenever the table came back
    # empty. That serves neither reader. An admin who has already wired the
    # source up never sees any of it again, though "which endpoint was this?"
    # is a question a WORKING source raises just as often; and an admin who
    # has not wired it up gets a wall of setup text where the page should
    # first say, in one sentence, what state their source is in.
    @integration
    Scenario: An idle source explains itself in a pane, not in a wall of setup text
      Given a source that has ingested nothing
      When the admin views the events section
      Then they see the governance section's shared empty state — a glyph, a
        headline and one sentence saying nothing has arrived yet
      And that sentence names no control, so renaming one cannot make it lie
      And the pane offers nothing to press, because only something upstream
        can make an event appear
      And the setup instructions are NOT in the page body

    # In both states, because the questions they answer outlive the setup.
    # It is a popover on a real button rather than a hover tooltip: the
    # instructions carry documentation links, and a link inside a hover-only
    # tooltip cannot be reached by keyboard or by touch.
    @integration
    Scenario: Setup instructions sit behind the heading, whatever the source is doing
      When the admin opens the information control beside the Events heading
      Then they see the endpoint to push to, what the trace store does with
        the spans, and what rotating this source's secret does
      And the documentation links inside it can be reached by keyboard
      And the control is there whether or not the source has ingested anything

    @integration
    Scenario: The pager offers no control it cannot honour
      When the admin looks at the events table
      Then there are no sortable column headers and no search box
      And the pager shows no grand total of events
      And only visited pages and the immediate next page can be opened

  Scenario: ingestSecret rotation
    When the admin clicks "Rotate secret"
    Then LangWatch generates a new secret without invalidating the old one
    And both secrets are accepted for a 24h grace window
    And after 24h the old secret is auto-invalidated
    And the upstream operator gets a clear paste-this-in instruction for the new value

  # A source is live while it is neither archived nor disabled. That one rule
  # (`ingestionSourceIsLive`, contract `source-health.ts`) is what the push
  # receivers, the pull scheduler and the pull worker all ask. The
  # `ingestion-source-status-literal` lint rule keeps it from being re-spelled.
  # Disabling only writes the status, so the source's history stays.
  @unit
  Scenario: A disabled push source refuses new batches
    Given a push source the admin has disabled
    When its sender posts a batch with the source's own secret to its own endpoint
    Then the receiver answers 403 "ingestion_source_disabled"
    And nothing is handed to a pipeline and the source is not stamped

  @unit
  Scenario: A disabled source answers a wrong endpoint as unknown
    Given a push source the admin has disabled
    When its secret is posted to another source's endpoint
    Then the receiver answers the same bare 401 "ingestion_source_unauthorized"

  @unit
  Scenario: A batch in flight when the source is disabled does not re-enable it
    Given a batch was let in just before the admin disabled its source
    When the batch is stamped as received
    Then the source stays disabled

  @unit
  Scenario: A pull run completing after the source is disabled does not re-enable it
    Given a pull run that delivered events was still being recorded when the admin disabled its source
    When the run's outcome is mirrored onto the source
    Then the source stays disabled
    And its cursor, error count and last success still reflect the run

  @unit
  Scenario: The first batch a source receives makes it active
    Given a source still awaiting its first event
    When a batch is stamped as received
    Then the source is active and its last event time is now

  # Governance records two lifecycle facts of a source, which nurturing tells Customer.io of
  # without reading governance's tables: lw.governance.ingestion_source_created and
  # lw.governance.ingestion_source_went_live. Each is recorded after its write commits and
  # never fails that write. A pulled source goes active through its run's mirror, not the
  # received-batch stamp, so it records no went-live fact.
  @unit
  Scenario: Creating a source records that it was created
    Given an admin of an organization
    When they create an ingestion source
    Then governance records ingestion_source_created naming the organization, source, type and admin

  @unit
  Scenario: A source's first data records that it went live, once
    Given a source still awaiting its first event
    When two batches are stamped as received
    Then governance records ingestion_source_went_live once, naming the source's creator

  @unit
  Scenario: A batch on a source already live records no lifecycle fact
    Given a source that has taken data
    When another batch is stamped as received
    Then governance records no lifecycle fact
    And the source's last event time still moves to now

  @unit
  Scenario: A batch on a disabled source records no lifecycle fact
    Given a source the admin disabled before its first data
    When a batch let in before the disable is stamped as received
    Then governance records no lifecycle fact
    And the source stays disabled

  @unit
  Scenario: A lifecycle fact that is not recorded never fails the create or the batch
    Given governance's ingestion-source pipeline refuses every record
    When a source is created and takes its first data
    Then the source is created and active
    And each refusal is reported

  @unit
  Scenario: Re-enabling a disabled source resumes ingestion
    Given a push source the admin disabled and then set back to active
    When its sender posts a batch with the same secret
    Then the receiver accepts it

  Scenario: Tenant isolation — sources are scoped to one org
    Given two orgs (acme-corp, beta-co) both have configured sources
    When acme-corp's admin lists ingestion sources
    Then only acme-corp's sources are visible
    And the per-source `ingestSecret` only authenticates against acme-corp's
      ingestion endpoint
    And cross-org event delivery is rejected with 403

  Scenario: Source deletion cascades correctly
    Given an IngestionSource has produced 50,000 historical events
    When the admin destroys the source
    Then a confirmation modal warns: "this deletes the source config but
      keeps 50,000 historical events readable in the Activity Monitor"
    And on confirm only the source row is deleted
    And historical events stay readable (TenantId-scoped) until manual purge
    And new events from the upstream operator's old config are rejected with 401

  Rule: A refused save says which field it is refusing

    @unit
    Scenario: An empty required field is named rather than described
      Given the composer is open on a source type with required fields
      And one required field is empty
      When the admin presses the create button
      Then that field is marked as the one holding up the save
      And the field says what to do about it
      And no source is created
      # The toast said some of the values were not valid and named none of
      # them, which leaves an admin auditing a form of a dozen fields
      # against one sentence. Anything the form can point at, it points at.

    @unit
    Scenario: A complaint about a hidden field is not left hidden
      Given a required field that only appears once a switch is turned off
      And that field is empty
      When the admin presses the create button
      Then the group holding it opens
      # Marking a control nobody can see is telling the admin the form is
      # wrong and then showing them a form on which everything is filled in.

    @unit
    Scenario: Answering a field clears the complaint about it
      Given the create button was pressed with a required field empty
      When the admin types a value into that field
      Then the field is no longer marked
      # A field that stays red after it has been answered reads as a
      # second, different rejection.

  Rule: What a source needs granted is read once, not on every visit

    @unit
    Scenario: The setup prose sits behind the heading, not above the fields
      When the admin opens the composer on any source type
      Then the body of the form starts with the fields
      And what the source reads and what it needs granted is behind an
        information control beside the drawer's heading
      # It is three or four sentences of prerequisites. Printed in the body
      # it pushed the fields it describes below the fold, and everyone who
      # had already read it scrolled past it every time after.

  Rule: One provider account is read by one connection

    Two connections reading the same report from the same provider account
    bill the same money twice: the same days arrive under two source
    identities and nothing stored says they describe one account. The
    refusal happens when the connection is saved, because by the time a run
    could prove it the admin who could fix it is long gone, and the days
    already recorded under both cannot be told apart afterwards.

    What counts as the same account differs by provider - the subscription
    for a cloud bill, the environment for a conversation feed, and for the
    providers that name nothing at setup time, the account the provider
    itself reports when it is asked with the administrator key. The refusal
    reads the same either way and always names the connection that got
    there first, because saying only that something is already connected
    sends an admin hunting through a list.

    Two connections onto one account stay legal wherever they cannot bill
    the same money twice: a cloud subscription whose bill one connection
    carries while another reads only conversations, and an account one
    connection reads spend from while another reads token usage. What is
    refused is a second connection reading the same report.

    @unit
    Scenario: A second connection to a subscription another connection reads is refused
      Given a connection already reading a cloud subscription
      When the admin saves another connection naming that same subscription
      Then the save is refused
      And the refusal names the connection that already reads it

    @unit
    Scenario: A second connection to an environment another connection reads is refused
      Given a connection already reading a conversation environment
      When the admin saves another connection naming that same environment written differently
      Then the save is refused
      And the refusal names the connection that already reads it
      # Written differently means the same environment with a trailing
      # slash, in another case, or with a path after it. A comparison that
      # takes the typed text at face value refuses almost nothing.

    @unit
    Scenario: A second connection reading the same report from an account already connected is refused
      Given a connection already reading a provider account through an administrator key
      When the admin saves another connection carrying that same key for that same report
      Then the save is refused
      And the refusal names the connection that already reads that account
      # The account is asked for by name while the connection is being
      # saved, so this holds whether or not the second connection carries
      # the same key as the first.

    @unit
    Scenario: A second key belonging to an account already connected is refused
      Given a connection already reading a provider account
      When the admin saves another connection carrying a different key for that same account
      Then the save is refused
      And the refusal names the connection that already reads that account
      # One organization holds several administrator keys - a rotation
      # overlap, a second admin, a service key beside a personal one - and
      # every one of them reads the same whole-organization spend.
      # Comparing the keys to each other refuses none of these.

    @unit
    Scenario: A usage connection and a cost connection may read the same account
      Given a connection reading token usage from a provider account
      When the admin saves another connection reading spend from that same account
      Then the save is accepted
      # Two different reports about one account, so no charge arrives twice.
      # Refusing this leaves a customer who wants both having to pick one.

    @unit
    Scenario: A connection whose account the provider will not confirm is not saved
      Given the provider cannot be asked which account an administrator key belongs to
      When the admin saves a connection carrying that key
      Then the save fails and says the account could not be confirmed
      And no connection is created
      # Letting it through unchecked is the same as having no guard at all:
      # the next save has nothing to compare against, and the two
      # connections then read the same bill for as long as they both live.

    @unit
    Scenario: A disabled connection still holds the account it read
      Given a connection reading a provider account that the admin has disabled
      When the admin saves another connection naming that same account for that same report
      Then the save is refused
      And the refusal says the disabled connection has to be archived first
      # A disabled connection can be turned back on, and the day it is, the
      # two of them start counting the same money. Archiving is the act
      # that gives the account up.

    @unit
    Scenario: An edit that points a connection at an account another connection reads is refused
      Given two connections reading two different provider accounts
      When the admin edits one of them to name the account the other reads
      Then the save is refused
      And the refusal names the connection that already reads it
      # Create and edit are two ways to reach the same forbidden state.
      # Guarding only the first leaves the second as the way round it.

    @unit
    Scenario: Saving a connection without changing the account it reads is allowed
      Given a connection reading a provider account
      When the admin renames it and saves it against the same account
      Then the save is accepted
      # A connection is not its own duplicate. Without this the guard
      # refuses every edit any admin ever makes to a working connection.

    @unit
    Scenario: The refusal never shows any part of the stored key
      Given a connection already reading a provider account through an administrator key
      When the admin saves another connection carrying that same key
      Then the refusal names the owning connection and nothing else about it
      And no part of either key appears in what the admin is shown
      And nothing worked out from either key is kept
      # What is kept beside the connection is the account name the provider
      # itself reports. It is not a secret and it cannot be turned back
      # into a key, which a stored scramble of a live customer credential
      # could not have promised.

  Rule: A wait the provider asked for outlives the attempt it was told to

    A provider answering that too many requests were made says how long to
    wait before asking again. That wait was being held against the single
    attempt that received it. An attempt running long enough is replaced by
    a fresh one, which starts from the same position immediately and asks
    again inside the window the provider had just closed - so the source
    spends its allowance arguing with a provider that has already said no.
    The wait belongs to the connection, not to the attempt.

    @unit
    Scenario: A replacement run honours a wait the run it replaced was told about
      Given a provider asked a run to wait before asking again
      When that run is replaced before the wait has passed
      Then the replacement does not ask the provider until the wait has passed

    @unit
    Scenario: The next scheduled run is pushed past the wait
      Given a provider asked a connection to wait longer than its cadence
      When the next run would otherwise fall due before the wait has passed
      Then it is scheduled for the end of the wait instead
      And the cadence the admin chose is unchanged

    @unit
    Scenario: A provider answering that too many requests were made has its wait read
      Given a provider answering that too many requests were made
      And the answer names how long to wait
      When the connection decides when to try again
      Then it waits at least as long as the provider asked
      And not the short fixed delay it would otherwise use
      # Two of the scheduled sources read this answer and two ignore it,
      # so the same provider behaviour is handled well on one connection
      # and retried into the ground on another.

    @unit
    Scenario: A run replaced before it finished records that it was abandoned
      Given a run that has been going longer than it is allowed to
      When a fresh run replaces it
      Then the history records that the earlier run was abandoned
      And it records which run replaced it
      # The replaced run used to end without recording anything at all, so
      # a wait it had been told about died with it, and its replacement
      # went straight back to the provider that had just said no.

    @unit
    Scenario: A suspended organization's connections pull nothing
      Given a scheduled connection of an organization whose only member is suspended
      When the connection's run comes due
      Then the provider is not asked and nothing is recorded in the history
      And the connection's schedule is kept, however long the suspension lasts

    @unit
    Scenario: A suspended organization's connection pulls again at its first slot after a lift
      Given a scheduled connection whose last run was skipped because its organization was suspended
      When the suspension is lifted and the connection's next run comes due
      Then the run pulls from where the last successful one stopped
      And the skipped run is not recorded as failed or abandoned

    @unit
    Scenario: A connection whose organization's standing cannot be read settles its run
      Given the standing of a scheduled connection's organization cannot be read
      When the connection's run comes due
      Then the run is retried without asking the provider
      And when its last attempt fails the same way the run is recorded as failed, so the next one is not held up

    @unit
    Scenario: A wait longer than a day is trimmed to a day
      Given a provider asking for a wait longer than a day
      When the connection records that wait
      Then it waits a day at most
      # The wait is a number read out of a provider answer, not one we
      # choose. Left unbounded, a single malformed answer stops a money
      # source for years with nothing on any screen explaining why.

    @unit
    Scenario: A wait that cannot be read as a length of time is treated as no wait
      Given a provider answering that too many requests were made
      And the wait it names cannot be read as a length of time
      When the connection decides when to try again
      Then it falls back to its usual cadence
      And every other connection keeps running
      # This value used to be handed straight to the part that works out
      # the next run, which rejects anything it cannot read. One provider
      # answering strangely stopped every scheduled connection, not one.

    @unit
    Scenario: A provider that says too many requests were made is asked only once in that run
      Given a provider answering that too many requests were made
      When the run receives that answer
      Then the run ends without asking again
      And it carries away the wait the provider named
      # Asking again inside the run turns one request into several at a
      # provider that has just asked for silence, and spends the wait it
      # named arguing rather than waiting.

  Rule: The report kind is fixed once a source has pulled

    # The adapter's two reports price the same spend twice over. A changed
    # report no longer matches the stored cursor, so the new report replays
    # from the configured start and its events land beside the old ones under
    # different ids, and the same money is counted twice. The full rule is
    # specified beside the edit form, in
    # platform/app/specs/governance/edit-pull-source-config.feature; this
    # scenario is the half only a real database can prove.

    @integration
    Scenario: A report change that waited on a pull run's cursor is refused
      Given a source that has never pulled
      And an admin submits a change of report
      When a pull run commits its cursor while the change is waiting to be written
      Then the save is refused rather than applied
      And the source keeps the report and the cursor the pull run left it with
      # The write waits on the pull run's row lock and re-reads the cursor as
      # the pull run left it, rather than deciding on the row as it read it
      # before the wait.
