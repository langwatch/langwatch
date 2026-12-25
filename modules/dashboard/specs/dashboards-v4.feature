Feature: Dashboards v4: where a board shows, what it reads, and a new chat for a new board
  As a member of an organization
  I want to keep the boards I use where I work, pick the data a board reads, and talk to Langy
  about the board I just made
  So that making and finding a board never moves me somewhere else or mixes up its data

  # Sources: the approved v4 design (a clickable mock, approved by the product lead on
  # 2026-12-08), ADR-003, and ADR-002, whose decisions 4 and 8 hold.
  #
  # Spec first: every scenario is @unimplemented until the build commit for its item binds a test
  # and drops the tag. Sections follow the build order, items 2 to 9 (item 1 is this spec).
  # The product owner's answers of 2026-12-09 (ADR-003, Revisions) changed some scenarios; each
  # changed one is @unimplemented again until a build commit binds it.
  # ADR-004 (2026-12-23) replaced the star, the New dashboard dialog's lines and the Data from
  # picker: dashboards-where-you-make-them.feature wins where the two differ. A star is now only
  # stored: no screen shows or changes one.
  # A star on an area is my placement there: Add existing stars, Remove from <area> un-stars, and
  # a Dashboards star is a Dashboards placement. A placement is mine alone (ADR-003): it changes
  # no board, home product, scope or other member's sidebar.
  # Scenarios in other files about what a board reads describe a board whose Data from was never
  # picked. Every scenario names its evidence; UI screenshots are taken in light and dark.

  Background:
    Given an organization "Acme" with projects "Shop" and "Ops", where release_dashboards is on
    And I read both projects and may create and edit dashboards in both, unless a scenario says otherwise
    And "the colleague" is another member of "Acme" who reads "Shop" only

  # ---- Item 3: a new board starts a new Langy chat ----
  # A new board is a new question, so the chat about the last one does not carry over.
  @integration
  Scenario: Creating a board starts a new Langy chat about it
    Given the Langy panel is closed, or open on a chat about a widget on another board
    When I create a board named "Weekly costs" in the New dashboard dialog
    Then the Langy panel opens, if it was closed, on a new chat titled "Weekly costs"
    And it reads "New chat: Weekly costs" and "I read this board, its data and its period."
    And its context chip names the new board and its period
    And under "About this board" it suggests questions about the board's data
    And the chat I had open is not deleted: the new chat offers it as "Earlier chat: <its title>", and the history lists it
    # Evidence: screenshots of the panel before and after Create, and of the history

  @integration
  Scenario: Opening a board I already have keeps the chat I have open
    Given the Langy panel is open on a chat
    When I open a stored board from a sidebar or from All dashboards
    Then the same chat stays open, and only its context chip changes to that board
    # Evidence: the panel's conversation id before and after

  @integration
  Scenario: A board is still made when Langy cannot start a chat
    Given Langy is off for me in "Acme", or starting a chat fails
    When I create a board in the New dashboard dialog
    Then the board is stored and opens as usual
    And the chat I had open, if any, is still in the history
    # Evidence: the create answer and a screenshot of the board, once with Langy off and once with the start refused

  # ---- Item 4: the stars that stay stored, though no screen shows them (ADR-004) ----
  @integration
  Scenario: Boards I added list oldest first, and I can drag them
    Given I added "Answer quality", then "Agent health", then "Team spend" to one product's sidebar
    When I open that area's sidebar
    Then it lists them in that order, after that product's own boards
    When I drag "Team spend" above "Answer quality"
    Then the sidebar lists it first at once, and after a reload, for me only
    And a board I add later goes after the others
    # Evidence: screenshots before and after the drag and after a reload, and as the colleague

  @integration
  Scenario: A board in the Dashboards sidebar opens in Dashboards
    Given "Answer quality" has no product
    When I click its row in the Dashboards sidebar
    Then it opens at its own address in the Dashboards chrome, its row marked as the page I am on
    And the product switcher stays on Dashboards
    # Evidence: a screenshot with the address bar, the switcher and the sidebar in frame

  @integration
  Scenario: Stars are mine alone
    Given I starred "Answer quality", an Organization board of "Shop", and the colleague starred nothing
    Then the colleague's list does not have it as starred
    And a star needs only that I may see the board: I can star a board I may only view
    And a star never changes the board's product, scope or name, or any sidebar
    # Evidence: screenshots as each member, and the board read before and after

  # Where a star is stored is the build's choice (ADR-003, Revisions): kept in DashboardFavourite
  # beside the placements, or folded into DashboardSidebarPlacement with existing stars migrated.
  @unit @integration
  Scenario: A star is stored once per member, area and board
    When my star on a board owned by "Shop" is stored
    Then one Dashboards placement holds my user id, "Acme", the board's id and that it is added
    And starring it again stores nothing new, and taking the star off removes or marks only that one
    And a star on a board I may not see is refused as not found, and nothing is stored
    And deleting the board removes every member's star on it
    # Evidence: the quoted star and unstar answers, and the rows on memory and Postgres

  @integration
  Scenario: A starred board I can no longer see leaves my stars
    Given I starred an Organization board of "Ops"
    When I lose read access to "Ops", or its author makes it Only me
    Then the placements read no longer names it
    # Evidence: the quoted placements answer before and after

  # ---- Item 5: a board made from the Coding agents "+" stays in Coding agents ----
  # The chrome is in the address (ADR-003, Revisions R4): "/dashboards/<id>" is the Dashboards
  # area's address and draws the Dashboards chrome; "/<area>/dashboards/<id>" draws that area's.
  # <area> is "coding-agents", "gateway", "governance" or, for LLM Ops, the project's slug.
  @integration
  Scenario: A board made from the Coding agents "+" opens in Coding agents
    When I create a board with New dashboard from the Coding agents sidebar's "+"
    Then it opens at "/coding-agents/dashboards/<its id>"
    And it shows the Coding agents chrome: the switcher on Coding agents and its sidebar showing
    And the Coding agents sidebar lists it at once, marked as the page I am on
    # Evidence: a screenshot with the address bar, the switcher and the sidebar in frame, light and dark

  @integration
  Scenario: A board opens in the chrome of the sidebar I opened it from
    Given "Team spend", an Organization board made in LLM Ops, is added to Coding agents
    When I click it in the Coding agents sidebar
    Then it opens at "/coding-agents/dashboards/<its id>" in the Coding agents chrome
    When I click it on All dashboards
    Then it opens at "/dashboards/<its id>" in the Dashboards chrome
    # Evidence: two screenshots with the address bar, the switcher and the sidebar in frame

  @integration
  Scenario: An area's address keeps its chrome through reload, a new tab and a shared link
    Given "Team spend" is open at "/coding-agents/dashboards/<its id>"
    When I reload, open the address in a new tab, or the colleague opens it from a link
    Then it draws the Coding agents chrome each time
    And the Gateway, Governance and project addresses do the same for Gateway, Governance and LLM Ops
    # Evidence: screenshots after a reload, in a new tab and as the colleague

  @integration
  Scenario: A board opened at "/dashboards/<id>" draws the Dashboards chrome
    When I open "/dashboards/<id>" from a link, in a new tab or from the address bar
    Then it draws the Dashboards chrome, whatever product the board is homed in
    # Evidence: a screenshot of a board homed in Gateway opened in a new tab at "/dashboards/<id>"

  @integration
  Scenario: An area address for an area I may not open falls back to the board's own address
    Given the colleague may not open Gateway
    When they open "/gateway/dashboards/<id>" of a board they may see
    Then it opens at "/dashboards/<id>" in the Dashboards chrome
    And an area address for a board they may not see answers as not found
    # Evidence: the address bar and a screenshot as the colleague, and the not-found answer

  @integration
  Scenario: A board of another project opens at its own address from a project's sidebar
    Given the "Shop" sidebar lists my Only me board of "Ops", and a Project board of "Ops" I added to Shop
    When I click either in the Shop sidebar
    Then it opens at "/dashboards/<its id>", since Shop's address cannot show another project's board
    And an Organization board of "Ops" and any board of Shop open at "/<shop>/dashboards/<its id>"
    # Evidence: the address bar after clicking each row

  # ---- Item 6: Create stores the board at once ----
  # Owner, approved design: "Create stores it at once and opens it here, already in the sidebar."
  @integration
  Scenario: Create in the New dashboard dialog stores the board at once
    When I create a board in the New dashboard dialog, from the library or from any product's "+"
    Then it is stored in one write, before it opens, homed in the product and at the scope I picked
    And it opens at its stored address, never at "/dashboards/new" or "/<project>/dashboards/new"
    And its product's sidebar and All dashboards list it at once
    And leaving it with no edit keeps it, empty, and reloading it opens the same stored board
    # Evidence: the quoted create answer, the address bar, and the library after leaving

  @integration
  Scenario: Pressing Create twice makes one board
    When I press Create twice before the first store is answered
    Then exactly one board is stored and opened
    # Evidence: the create calls in the network panel, and the library after

  @integration
  Scenario: A refused Create keeps the dialog open and makes nothing
    When the server refuses the store, or the call fails
    Then the dialog stays open with what I entered and says why, and Create can be pressed again
    And no board is listed or opened, and no Langy chat is started
    # Evidence: a screenshot with the call refused, and the library after

  # ---- Item 7: Add existing and Remove from <area> ----
  # Owner, v3 review: "Coding agents and LLM Ops: remove from the area without deleting." and
  # "Add existing should be the full table, not a short list." Revisions (ADR-003): every area
  # has Add existing, and starring on an area, adding to it and removing from it are one
  # placement, mine alone.
  @integration
  Scenario: Every product's "+" offers New dashboard and Add existing
    When I press "+" in a product's sidebar: Coding agents, LLM Ops, Gateway, Governance
    Then a menu offers "New dashboard", "Opens the New dashboard dialog", and "Add existing", "Pick a dashboard you can see"
    And "New dashboard" opens the New dashboard dialog for that product
    # Evidence: a screenshot of the menu in each area

  @integration
  Scenario: Add existing is the full dashboards table
    When I choose "Add existing" from the Coding agents "+"
    Then a dialog "Add to Coding agents" opens with "Search dashboards" over a table of every board I may see in "Acme", as All dashboards lists them
    And in a project, "Add to <project>" lists and searches only that project's boards
    And it leaves out a board with no product, which only Dashboards lists
    And its columns are a tick, Name, Product, Shared with, Owner and Updated, and Name and Updated sort it
    And it has no row menu
    And it is paged, saying "<first> to <last> of <total> dashboards" and "Page <n> of <pages>"
    And typing in the search narrows the whole list, not only the page shown
    And a board already in my Coding agents sidebar says "Already here" and its tick is disabled
    # Evidence: screenshots of the dialog, a search, a sort and a second page, and the project's

  @integration
  Scenario: Adding existing boards lists them in that sidebar, for me only
    Given "Agent health" is an Organization board homed in LLM Ops
    When I tick it in "Add to Coding agents" and press "Add 1 dashboard"
    Then my Coding agents sidebar lists it at once and a toast says "Added to Coding agents"
    And it is still homed in LLM Ops, at the same scope and address, and still in the LLM Ops sidebar
    And the colleague's Coding agents sidebar does not list it
    And with nothing ticked the add button is disabled, and Cancel adds nothing
    # Evidence: screenshots of my sidebar and the toast, of the colleague's sidebar, and the board read after

  @integration
  Scenario: A sidebar row's menu offers Remove from its area, and no Shows in
    When I open the "⋮" menu of a board in a product's sidebar
    Then it offers "Remove from <that area>" after Duplicate and before Delete
    And in the Dashboards sidebar it offers no Remove: a board with no product is listed nowhere else
    And it offers no "Shows in…"
    And "Remove from <that product>" is offered on a board I may only view, since it changes only my sidebar
    # Evidence: screenshots of the menu as an editor and as a viewer, in both products

  @integration
  Scenario: Remove from <area> takes a board out of that sidebar, for me only
    Given "Team spend", an Organization board homed in Coding agents, is in my Coding agents sidebar and the colleague's
    When I choose "Remove from Coding agents" in its row's menu
    Then it leaves my Coding agents sidebar at once and a toast says "Removed from Coding agents"
    And it is not deleted: All dashboards still lists it, with its home, scope and address unchanged
    And the colleague's Coding agents sidebar still lists it
    And "Remove from <area>" does the same in every other area
    # Evidence: screenshots of the menu, my sidebar and the toast, All dashboards, and the colleague's sidebar

  @integration
  Scenario: Add existing brings back a board I removed
    Given I removed "Team spend" from my Coding agents sidebar
    When I open "Add to Coding agents"
    Then "Team spend" can be ticked, with no "Already here"
    When I add it
    Then my Coding agents sidebar lists it again
    # Evidence: screenshots of the dialog and the sidebar

  @integration
  Scenario: Removing a board I added takes it out again
    Given I added "Agent health", homed in LLM Ops, to Coding agents
    When I choose "Remove from Coding agents" on it
    Then it leaves my Coding agents sidebar and stays in the LLM Ops sidebar
    # Evidence: screenshots of both sidebars

  @integration
  Scenario: A removal holds until I add the board back
    Given I removed "Team spend" from my Coding agents sidebar
    When it is renamed, gets a new widget, or its scope changes
    Then my Coding agents sidebar still does not list it
    # Evidence: the sidebar after each change

  @integration
  Scenario: I can remove My dashboard from my sidebar like any other board
    Given my "My dashboard" is in my LLM Ops sidebar for "Shop"
    When I choose "Remove from Shop" in its row's menu
    Then it leaves my sidebar and a toast says "Removed from Shop"
    And it is not deleted, and Delete on it stays disabled
    And opening "/Shop/dashboards" does not make a new "My dashboard"
    And Add existing brings it back
    # Evidence: screenshots of the menu, the sidebar after, and the library row

  # Storage (ADR-003, Revisions): DashboardSidebarPlacement, keyed by user, organization, area
  # and board, marked added or removed; stars may stay in DashboardFavourite or fold in here.
  @unit @integration
  Scenario: My additions and removals are stored per member, organization and area
    When I add a board to Coding agents and remove another from LLM Ops in "Acme"
    Then the sidebar reads answer them to me alone, and no board, star or other member's sidebar changes
    And my sidebars in another organization are unchanged
    And each write needs only that I may see the board: for a board I may not see it is refused as not found and nothing is stored
    And a board that is deleted, or that I can no longer see, is skipped in my sidebars and in Add existing
    # Evidence: the quoted add, remove and sidebar answers, as me and as the colleague

  @integration
  Scenario: A failed add or remove changes nothing
    When adding from "Add to Coding agents" fails
    Then the dialog stays open with my ticks and says the boards were not added, and the sidebar is unchanged
    When "Remove from Coding agents" fails
    Then the board stays in the sidebar and an error says it was not removed
    # Evidence: screenshots with each call blocked

  # ---- Item 8: what a saved Data from reads, and sharing warns ----
  # No screen picks a Data from any more (ADR-004): these hold for the boards that have one saved,
  # and for a change sent to the API. "Picks" below is that change.
  @integration
  Scenario: Picking a source makes the board read it
    Given a board reading "Shop", whose widgets name no projects
    When its Data from is changed to "Ops"
    Then its widgets read "Ops", and each says so
    And no card keeps what it showed from the earlier source
    And everyone who opens the board reads "Ops", each under their own permissions
    # Evidence: screenshots before and after, and the runs' params

  @integration
  Scenario: Picking a source never changes who can see the board
    Given my Only me board
    When its Data from is changed to any source
    Then it stays Only me
    # Evidence: the board read before and after

  @integration
  Scenario: Coding agents offers only my own, to every member
    Given I am an organization admin
    Then the sources I may read name no other member's coding agents
    And a Data from change that names another member's coding agents is refused, and the board is unchanged
    # Evidence: the quoted sources as the admin, and the quoted refusal

  @integration
  Scenario: Gateway and Governance are offered only to a member who may open them
    Given I may open neither Gateway nor Governance in "Acme"
    Then the sources I may read have no Gateway and no Governance
    And a Data from change to either is refused, and the board is unchanged
    # Evidence: the quoted sources as that member, and the quoted refusals

  # A combined project (an aggregate) reads its member projects and holds no data of its own, so
  # a board on one would show nothing. Reading the members' data is a separate decision.
  @integration
  Scenario: Data from never offers a combined project
    Given I read "All shops", which combines "Shop" and "Workshop"
    Then the sources I may read name "Shop" and "Workshop", and never "All shops"
    And a Data from change to "All shops" is refused because it is a combined project, and the board is unchanged
    And a change to a combined project I cannot read is refused as any project I cannot read
    # Evidence: the quoted sources, and the quoted refusals

  # No screen can change the saved source (ADR-004), so it says the same to an editor and a viewer.
  @unit @integration
  Scenario: A board already on a combined project says so in place of its charts
    Given a board whose stored Data from is "All shops"
    When I open it, whether I may edit it or only view it
    Then in place of the charts it says "This dashboard can't show a combined project" and "It reads All shops, which combines several projects. Open one of them and make a new dashboard there."
    And no widget runs, and nothing is said of the projects it combines
    And it offers no "Add a widget" and opens no widget editor
    And a board on an ordinary project, or on a project I cannot read, opens as before
    # Evidence: a screenshot as an editor and as a viewer, and no run in the network log

  @integration
  Scenario: Only a member who may edit the board can change Data from
    Given a board I may only view
    Then a Data from change I send is refused with "permission_denied", and the board is unchanged
    # Evidence: a screenshot of the header, and the quoted refusal

  @integration
  Scenario: A board stored before Data from could be picked reads as before
    Given boards of every home product and scope, stored before this change
    Then each reads what it read before
    # Evidence: the runs' params before and after the change, for each kind of board

  # The Gateway traces sit in the organization's hidden governance project (ADR-002 decision 11).
  # Revisions (ADR-003): no security review; a member who may see Gateway may use it on a board.
  @integration @unimplemented
  Scenario: "Gateway traffic" reads the Gateway traces of the keys I can see
    Given a board whose Data from is "Gateway traffic"
    When I open it
    Then its widgets read the Gateway traffic of the virtual keys I can see, by the rules of "An org-level board reads Gateway traces in the governance project, for the keys I can see"
    # Evidence: as that scenario names

  # Until those reads are built, Gateway traffic and Governance name my projects one by one, as
  # "All your data" does (ADR-003).
  @unit @integration
  Scenario: A Gateway or Governance Data from reads only my own projects
    Given an Organization board whose Data from is "Gateway traffic" or "Governance"
    When the colleague opens it
    Then a widget naming no projects reads the colleague's projects and their own personal project, named one by one
    And no run asks for "all", for my personal project, or for a project the colleague cannot read
    And a widget naming projects reads those alone
    # Evidence: the runs' params as the colleague, an organization admin

  @integration
  Scenario: Sharing a board that reads my coding agents warns first
    Given my Only me board whose Data from is "Your coding agents"
    When I pick Organization in its "Who can see it" control
    Then a dialog asks "Share with everyone in Acme?"
    And it says "The charts read your coding agents. Only you can read them."
    And it warns "Other members see the layout with no data."
    And it offers Cancel and "Share anyway"
    When I press Cancel
    Then the board stays Only me
    When I press "Share anyway"
    Then the board becomes Organization, and its Data from is unchanged
    # Evidence: screenshots of the dialog and of the board after each choice

  @integration
  Scenario: Sharing a board whose data others can read does not warn
    Given my Only me board whose Data from is "Shop"
    When I pick Organization in its "Who can see it" control
    Then it becomes Organization with no warning
    # Evidence: the board read after, and no dialog in the screenshot

  @integration
  Scenario: A colleague who opens a board on my coding agents sees why it is empty
    Given my Organization board whose Data from is "Your coding agents", its widgets naming no project
    When the colleague opens it
    Then in place of the charts it says "You can't read this dashboard's data" and "It reads its owner's coding agents, which only they can read. Duplicate it to use your own."
    And no widget shows any of my data, and no run of theirs reads my coding agents
    When they press "Duplicate with my data"
    Then an Only me copy is made for them, reading their own coding agents, and it opens
    # Evidence: screenshots as the colleague, the runs' params, and the copy's read

  @unit @integration
  Scenario: A copy of a board keeps its Data from
    When I duplicate a board from the library, a sidebar row or the board itself
    Then the copy reads the Data from the board has now
    And a board on another member's coding agents gives a copy on my own coding agents
    And that copy is Only me, whatever the board's scope
    And every copy's widgets keep the projects they name
    And a board never picked gives a copy that has none either, when stored in the project it was shown in
    When the server refuses me that Data from
    Then an error says "You can't read that data" and "You can't read the data chosen for this dashboard. Nothing was changed or copied."
    And the copy is refused before anything is written
    # Evidence: the quoted boards.createAtScope and dashboardWidgets.create inputs of each copy

  # A board never picked reads the project it is shown in, so its copy would read another one.
  @integration
  Scenario: A copy stored in another project reads what its board showed
    Given a board of "Shop" whose Data from was never picked, and "Ops" is my store project
    When I duplicate it from the library
    Then the copy's Data from is "Shop", whatever the board's scope
    And a board shown in my own personal project gives a copy on my own coding agents
    And where a widget names another project the copy has no Data from, and its widgets that name none name "Shop"
    And a Gateway or Governance board's copy has no Data from, since it reads all my projects anywhere
    # Evidence: the quoted boards.createAtScope and dashboardWidgets.create inputs

  # With the area on, a sidebar row copies as the library does (dashboards-organization-area.feature).
  @integration
  Scenario: With the organization's Dashboards area off, a copy from a project's sidebar keeps the board's product
    Given the organization's Dashboards area is off
    And an Organization board homed in Gateway
    When I duplicate it from its sidebar row or its pinned row
    Then the copy is homed in Gateway, at Organization
    # Evidence: the quoted boards.createAtScope input

  @integration
  Scenario: A copy of an Only me board is Only me
    Given an Only me board of mine in "Shop"
    When I duplicate it from its sidebar row or its pinned row
    Then the copy is Only me, also when the board became Only me after the sidebar listed it
    And a copy made there of an LLM Ops Project or Organization board is Project
    When the server refuses me an Only me board
    Then an error says so, and no copy is made at any other scope

  @integration
  Scenario: A dashboard that comes with widgets is refused before anything is written
    Given I may create dashboards in "Shop" but not edit them
    When I duplicate a Project board or add a template
    Then an error says so, and no empty dashboard is left behind
    # Evidence: every write each one sent

  @integration
  Scenario: A new board's Data from is checked before the board is made
    Given I may create and edit dashboards in "Shop"
    When a board is made with a Data from I may pick
    Then it is stored with that Data from in the one write that makes it
    When a board is made with a Data from I may not pick, or a combined project
    Then it is refused as a Data from change is, and no board is made
    And a member who may create dashboards but not edit them is refused any Data from, and no board is made
    And a board made with no Data from has none, as before
    # Evidence: the quoted answers, and the boards stored after each

  @integration
  Scenario: Duplicating a board on a combined project makes no copy and says why
    Given a board whose stored Data from is the combined project "All shops"
    When I duplicate it
    Then an error says "This dashboard can't be copied" and "It reads a project that combines several projects. Open one of them and make a new dashboard there."
    And the copy is refused before anything is written
    # Evidence: a screenshot of the error, and the library after

  # ---- Item 9: "All your data" ----
  # Built: my projects and my own coding agents. Unbuilt: the Gateway read in the governance
  # project (dashboards-organization-area.feature), so no Gateway or Governance row is read yet.
  @integration @unimplemented
  Scenario: A board reading "All your data" mixes every source I can read
    Given my board whose Data from is "All your data"
    When I open it
    Then its widgets read my coding agents, every project I can read, the Gateway traffic of the keys I can see, and Governance where I may open it
    And no row comes from a project I cannot read, from another member's coding agents or personal project, or from a key I cannot see
    And reading more than 100 projects says so on the card, as an org-level board's "All projects" does
    # Evidence: the runs' params and a row count per source, for a member and for an organization admin

  @integration
  Scenario: A shared board reading "All your data" shows each reader their own data
    Given my Organization board whose Data from is "All your data"
    When the colleague opens it
    Then it reads the colleague's own coding agents and the sources the colleague can read, never mine
    And making it Organization gave no warning, since nobody reads data that is not theirs
    # Evidence: screenshots and runs' params as me and as the colleague

  # Built: a failed read of what I may read runs nothing. Unbuilt: the key read, with Gateway.
  @integration @unimplemented
  Scenario: "All your data" fails closed
    Given my board whose Data from is "All your data"
    When the virtual keys I can see cannot be read
    Then the charts say "Couldn't load" with Retry and show no figures
    And a reader without gatewayUsage:view gets no Gateway row, and one who may not open Governance gets no Governance row
    # Evidence: screenshots with the key read failed, and runs' params for each reader

  # A run naming no project is refused, so a reader with none runs nothing rather than a card
  # of validation errors.
  @unit @integration
  Scenario: A board reading my projects says so when I can read none
    Given I can read no shared project and have no personal project in the organization
    When I open a board whose Data from is "All your data", Gateway or Governance, or an old Gateway or Governance board in the organization area
    Then in place of the charts it says "You have no data you can read in this organization yet, so this dashboard has nothing to show."
    And no widget is drawn or run, and no card shows an error
    # Evidence: a screenshot as that reader, and no run in the network log
