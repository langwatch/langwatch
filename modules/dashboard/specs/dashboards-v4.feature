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
  # A star on an area is my placement there: Add existing stars, Remove from <area> un-stars, and
  # a Dashboards star is a Dashboards placement. A placement is mine alone (ADR-003): it changes
  # no board, home product, scope or other member's sidebar.
  # "Star on…" sits beside "Move to product…" on a library row (ADR-003, Revisions R11); a sidebar
  # row offers "Star on…" and no "Move to product…". dashboards-organization-area.feature owns
  # the move.
  # Scenarios in other files about what a board reads describe a board whose Data from was never
  # picked. Every scenario names its evidence; UI screenshots are taken in light and dark.

  Background:
    Given an organization "Acme" with projects "Shop" and "Ops", where release_dashboards is on
    And "the organization's Dashboards area" and "Dashboards in every product" are on
    And I read both projects and may create and edit dashboards in both, unless a scenario says otherwise
    And "the colleague" is another member of "Acme" who reads "Shop" only

  # ---- Item 2: the New dashboard dialog says where the board is saved and what it reads ----
  # Owner, v3 review: remove "Lives in ... Move it from Dashboards" from the New dashboard dialog.
  @integration
  Scenario: The New dashboard dialog no longer says where a board lives or to move it
    When I open New dashboard from the library, from Quick Search's "Create a dashboard", or from the "+" of any product's Dashboards section
    Then no dialog shows "Lives in <product>." or "Move it from Dashboards.", whatever product is picked
    # Evidence: a screenshot of the dialog from each entry point, light and dark

  @integration
  Scenario: A board made from Coding agents says where it is saved and what it reads
    When I open New dashboard from the Coding agents sidebar's "+"
    Then the dialog asks for a name and who can see it, with Only me picked
    And one line reads "Saved in Coding agents, reading your coding agents. You stay here."
    # Evidence: a screenshot of the dialog

  @integration
  Scenario: The saved line names the board's product and the source it will read
    When I open New dashboard from any entry point
    Then one line reads "Saved in <product>, reading <source>. You stay here."
    And <product> is the dialog's product, and in the library it follows the Product choice
    And <source> is what the new board's "Data from" shows once it opens
    When I pick LLM Ops, then Project and "Ops", in the library's dialog
    Then the line reads "Saved in LLM Ops, reading Ops. You stay here."
    When the dialog's product is Gateway or Governance
    Then the line reads "Saved in <product>, reading all data you can read. You stay here."
    When the dialog's product is Coding agents and the board is stored in a project that is not my personal one
    Then the line reads "Saved in Coding agents, reading <that project>. You stay here."
    And once the board opens its header reads "Data from <that project>"
    # Evidence: screenshots of the dialog for each product, each beside the opened board's Data from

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

  # ---- Item 4: a star puts a board in the Dashboards sidebar ----
  # Owner, v3 review: "The Dashboards sidebar looks empty. A new board should land there." and
  # "A star on each row of All dashboards puts it in or out of the sidebar."
  @integration
  Scenario: All dashboards has a star column that says what is in the Dashboards sidebar
    Given I starred "Answer quality" and not "Agent health"
    When I open "/dashboards"
    Then the table's first column is a star, with a star in its header
    And "Answer quality" shows a filled star and "Agent health" an outline star
    And the Dashboards sidebar lists "Answer quality" under "All dashboards", with a star icon, and not "Agent health"
    # Evidence: a screenshot of the library and its sidebar, light and dark

  @integration
  Scenario: Clicking a star adds the board to the Dashboards sidebar or takes it out
    When I click the outline star of "Agent health"
    Then its star fills, the Dashboards sidebar lists it at once with no reload, and a toast says "Added to the sidebar"
    When I click its filled star
    Then its star is an outline again, it leaves the Dashboards sidebar, and a toast says "Removed from the sidebar"
    And All dashboards still lists it, unchanged
    And the star is a button I can reach and press from the keyboard, whose name says whether the board is in the sidebar
    # Evidence: screenshots after each click, and the board read before and after

  @integration
  Scenario: A library row's menu adds the board to the sidebar or removes it
    When I open the "⋮" menu of a row with an outline star
    Then it offers "Add to sidebar", which stars the board
    When I open the "⋮" menu of a row with a filled star
    Then it offers "Remove from sidebar", which takes the star off and says "Removed from the sidebar"
    And neither deletes the board, and Delete stays its own entry, which asks first
    # Evidence: screenshots of both menus and the toast

  @integration
  Scenario: Remove from sidebar in the Dashboards sidebar takes the star off and keeps the board
    Given "Answer quality" is starred and listed in the Dashboards sidebar
    When I open its row's "⋮" menu and choose "Remove from sidebar"
    Then it leaves the Dashboards sidebar, its star on All dashboards is an outline, and the board is not deleted
    # Evidence: screenshots of the sidebar and the library row after

  @integration
  Scenario: Starred boards list oldest star first, and I can drag them
    Given I starred "Answer quality", then "Agent health", then "Team spend" on one area
    When I open that area's sidebar
    Then it lists them in that order, oldest star first
    When I drag "Team spend" above "Answer quality"
    Then the sidebar lists it first at once, and after a reload, for me only
    And a board I star later goes after the others
    # Evidence: screenshots before and after the drag and after a reload, and as the colleague

  @integration
  Scenario: A board in the Dashboards sidebar opens in Dashboards
    Given "Answer quality", homed in LLM Ops, is starred
    When I click its row in the Dashboards sidebar
    Then it opens at its own address in the Dashboards chrome, its row marked as the page I am on
    And the product switcher stays on Dashboards
    # Evidence: a screenshot with the address bar, the switcher and the sidebar in frame

  @integration
  Scenario: A board made in Dashboards is starred at once
    Given nothing is starred, so the Dashboards sidebar lists only "All dashboards"
    When I create a board with the library's "New dashboard"
    Then it is stored, starred and listed in the Dashboards sidebar at once, marked as the page I am on
    And it opens in the Dashboards chrome, whatever product it is homed in
    And its row on All dashboards shows a filled star
    # Evidence: screenshots of the sidebar, the board and the library row

  @integration
  Scenario: Stars are mine alone
    Given I starred "Answer quality", an Organization board of "Shop", and the colleague starred nothing
    Then the colleague's Dashboards sidebar does not list it, and their row shows an outline star
    And a star needs only that I may see the board: I can star a board I may only view
    And a star never changes the board's home product, scope or name, or any product's Dashboards section
    # Evidence: screenshots as each member, and the board read before and after

  # Where a star is stored is the build's choice (ADR-003, Revisions): kept in DashboardFavourite
  # beside the placements, or folded into DashboardSidebarPlacement with existing stars migrated.
  @unit @integration
  Scenario: A star is stored once per member, area and board
    When I star a board owned by "Shop" from "/dashboards"
    Then one Dashboards placement holds my user id, "Acme", the board's id and that it is added
    And starring it again stores nothing new, and taking the star off removes or marks only that one
    And a star on a board I may not see is refused as not found, and nothing is stored
    And deleting the board removes every member's star on it
    # Evidence: the quoted star and unstar answers, and the rows on memory and Postgres

  # Stars made before v4 were the pins of the LLM Ops sidebar with the area off; they carry over
  # whichever storage the build picks.
  @integration
  Scenario: Boards starred before v4 show in the Dashboards sidebar
    Given I pinned boards in "Shop" and in "Ops" before this change, and starred a From LangWatch template
    When I open "/dashboards"
    Then the Dashboards sidebar lists those boards I may still see, and no template
    # Evidence: a screenshot of the sidebar, and the star rows it read

  @integration
  Scenario: A star the server refuses goes back
    When I click a star and the save fails
    Then the star shows what it showed before, the sidebar is unchanged, and an error says the sidebar was not changed
    # Evidence: a screenshot with the call blocked

  @integration
  Scenario: A starred board I can no longer see leaves the Dashboards sidebar
    Given I starred an Organization board of "Ops"
    When I lose read access to "Ops", or its author makes it Only me
    Then the Dashboards sidebar no longer lists it
    # Evidence: screenshots of the sidebar before and after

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
    Given "Team spend", an Organization board homed in LLM Ops, is starred on Coding agents
    When I click it in the Coding agents sidebar
    Then it opens at "/coding-agents/dashboards/<its id>" in the Coding agents chrome
    When I click it in the Dashboards sidebar, or on All dashboards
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
    Given the "Shop" sidebar lists my Only me board of "Ops", and a Project board of "Ops" I starred on Shop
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
    And no board is listed, starred or opened, and no Langy chat is started
    # Evidence: a screenshot with the call refused, and the library after

  # ---- Item 7: Star on, Add existing and Remove from <area> ----
  # Owner, v3 review: "Coding agents and LLM Ops: remove from the area without deleting." and
  # "Add existing should be the full table, not a short list." Revisions (ADR-003): every area
  # has Add existing, and starring on an area, adding to it and removing from it are one
  # placement, mine alone.
  @integration
  Scenario: Every area's "+" offers New dashboard and Add existing
    When I press "+" in any area's sidebar: Dashboards, Coding agents, LLM Ops, Gateway, Governance
    Then a menu offers "New dashboard", "Opens the New dashboard dialog", and "Add existing", "Pick a dashboard you can see"
    And "New dashboard" opens the New dashboard dialog for that product
    # Evidence: a screenshot of the menu in each area

  @integration
  Scenario: Add existing is the full dashboards table
    When I choose "Add existing" from the Coding agents "+"
    Then a dialog "Add to Coding agents" opens with "Search dashboards" over a table of every board I may see in "Acme", as All dashboards lists them
    And in a project, "Add to <project>" lists and searches only that project's boards
    And in Dashboards it leaves out a board in no project I read, which the library offers no star on
    And its columns are a tick, Name, Product, Shared with, Owner and Updated, and Name and Updated sort it
    And it has no star column and no row menu
    And it is paged, saying "<first> to <last> of <total> dashboards" and "Page <n> of <pages>"
    And typing in the search narrows the whole list, not only the page shown
    And a board already in my Coding agents sidebar says "Already here" and its tick is disabled
    # Evidence: screenshots of the dialog, a search, a sort and a second page, and the project's

  @integration
  Scenario: Adding existing boards lists them in that sidebar, for me only
    Given "Agent health" is an Organization board homed in LLM Ops
    When I tick it in "Add to Coding agents" and press "Add 1 dashboard"
    Then my Coding agents sidebar lists it at once and a toast says "Added to Coding agents"
    And it is starred on Coding agents for me, as "Star on…" shows
    And it is still homed in LLM Ops, at the same scope and address, and still in the LLM Ops sidebar
    And the colleague's Coding agents sidebar does not list it
    And with nothing ticked the add button is disabled, and Cancel adds nothing
    # Evidence: screenshots of my sidebar and the toast, of the colleague's sidebar, and the board read after

  @integration
  Scenario: A sidebar row's menu offers Remove from its area, and no Shows in
    When I open the "⋮" menu of a board in any area's sidebar
    Then it offers "Remove from <that area>" after Duplicate and before Delete
    And in the Dashboards sidebar it is "Remove from sidebar", as item 4 says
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
    And it is no longer starred on Coding agents for me, as "Star on…" shows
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
  Scenario: "Star on…" places a board on the areas that matter to it, for me only
    When I open the "⋮" menu of a board in the library or in a sidebar
    Then it offers "Star on…", and a sidebar row offers no "Move to product…"
    And it lists Dashboards, Coding agents, Governance and Gateway, then by name the board's own project, the project in view and any project I starred it on, none of them personal
    And it lists no other project of the organization
    And a starred-on project I untick stays listed, unticked, until the "Star on…" submenu closes, alone or with the "⋮" menu, or until I can no longer open that project, and is not listed the next time that submenu opens
    And each is ticked where the board is in my sidebar of that area
    When I tick Coding agents
    Then my Coding agents sidebar lists the board at once, as Add existing would
    When I untick it
    Then it leaves my Coding agents sidebar, as "Remove from Coding agents" would
    And ticking Dashboards is the same as its star on All dashboards
    And Gateway and Governance are offered only where I may open them
    And no tick changes the board's home product, scope, address or another member's sidebar
    And "Star on…" is offered on a board I may only view
    # Evidence: screenshots of the menu, the sidebars after each tick, and the board read after

  @integration
  Scenario: I can remove My dashboard from my sidebar like any other board
    Given my "My dashboard" is in my LLM Ops sidebar for "Shop"
    When I choose "Remove from Shop" in its row's menu
    Then it leaves my sidebar and a toast says "Removed from Shop"
    And it is not deleted, and Delete on it stays disabled
    And opening "/Shop/dashboards" does not make a new "My dashboard"
    And Add existing or "Star on…" brings it back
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

  # ---- Item 8: Data from picks the board's source, and sharing warns ----
  # Data from is one setting of the board, the same for everyone who opens it; each reader still
  # reads it under their own permissions (ADR-003, decision 5).
  @integration
  Scenario: Data from is a picker grouped by product
    Given a board I may edit
    When I click its header's "Data from"
    Then a menu opens with "Search projects and products" over the sources I may read, under each product's switcher icon and name:
      | group         | source              | note                                           |
      | Coding agents | Your coding agents  | Only yours. Other people's are never listed.   |
      | LLM Ops       | the projects I read | my last-used project first, marked "Last used" |
      | Gateway       | Gateway traffic     | Virtual keys you can see                       |
      | Governance    | Governance          | AI tools, licences and spend                   |
    And the LLM Ops group says how many projects I read, lists three, then "Type to search all <n> projects"
    And the source the board reads now is ticked
    # Evidence: screenshots of the open picker, light and dark

  @integration
  Scenario: Typing in Data from finds any project I read
    Given I read 50 projects
    When I type "sho" in the picker
    Then it lists the projects I read whose name holds "sho", whatever the case, and the LLM Ops group says "<k> of 50"
    And it never lists a project I cannot read or another member's personal project
    # Evidence: a screenshot of the search, and the listed names against my readable projects

  @integration
  Scenario: Picking a source makes the board read it
    Given a board reading "Shop", whose widgets name no projects
    When I pick "Ops" in Data from
    Then its header reads "Data from Ops", a toast says "Data from Ops", and its widgets read "Ops"
    And no card keeps what it showed from the earlier source
    And everyone who opens the board reads "Ops", each under their own permissions
    # Evidence: screenshots before and after, and the runs' params

  # Revisions (ADR-003): Data from is the board's outer limit; a widget narrows inside it. If
  # narrowing proves too hard, the fallback is the error of the second half of this scenario.
  @integration
  Scenario: A widget can narrow inside Data from, never reach past it
    Given a board whose Data from is "All your data"
    When a widget's query names "Ops" only
    Then that widget reads "Ops" alone, and the others read the board's whole source
    Given a board whose Data from is "Shop"
    When a widget's query names "Ops"
    Then that widget reads nothing and says its data is outside this board's Data from
    # Evidence: the runs' params per widget, and a screenshot of the error card

  @integration
  Scenario: A widget outside Data from names the project it reads past
    Given a board whose Data from is "Shop"
    When a widget's query names "Ops", which I can read
    Then the widget says "This widget names Ops, which isn't in this board's Data from, so it reads nothing."
    And when it names more than three projects I can read, it names the first three and counts the rest
    And every project it names past Data from shows on hover
    # Evidence: a screenshot of the card

  @integration
  Scenario: A widget outside Data from never names a project I can't see
    Given a board whose Data from is "Shop"
    When a widget's query names "Ops", which I can read, and a project I can't read
    Then the widget says it names "Ops and a project you can't see"
    And neither the name nor the id of the project I can't read shows anywhere on the card
    And while the projects I can read are still loading, it names no project at all
    # Evidence: a screenshot of the card, viewed by a member who cannot read that project

  @integration
  Scenario: A widget naming projects under Gateway traffic says why it reads nothing
    Given a board whose Data from is "Gateway traffic"
    When a widget's query names any project
    Then the widget says this board's Data from can't be narrowed to projects
    # Evidence: a screenshot of the card

  @integration
  Scenario: Picking a source never changes who can see the board
    Given my Only me board
    When I pick any source in Data from
    Then it stays Only me
    # Evidence: the board read before and after

  @integration
  Scenario: Coding agents offers only my own, to every member
    Given I am an organization admin
    When I open Data from
    Then Coding agents offers "Your coding agents" alone, and no other member's
    And a Data from change that names another member's coding agents is refused, and the board is unchanged
    # Evidence: the picker as the admin, and the quoted refusal

  @integration
  Scenario: Gateway and Governance are offered only to a member who may open them
    Given I may open neither Gateway nor Governance in "Acme"
    When I open Data from
    Then it has no Gateway and no Governance group
    And a Data from change to either is refused, and the board is unchanged
    # Evidence: the picker as that member, and the quoted refusals

  # A combined project (an aggregate) reads its member projects and holds no data of its own, so
  # a board on one would show nothing. Reading the members' data is a separate decision.
  @integration
  Scenario: Data from never offers a combined project
    Given I read "All shops", which combines "Shop" and "Workshop"
    When I open Data from
    Then it offers "Shop" and "Workshop", and never "All shops"
    And a Data from change to "All shops" is refused because it is a combined project, and the board is unchanged
    And a change to a combined project I cannot read is refused as any project I cannot read
    # Evidence: the picker, and the quoted refusals

  @unit @integration
  Scenario: A board already on a combined project says so in place of its charts
    Given a board I may edit whose stored Data from is "All shops"
    When I open it
    Then in place of the charts it says "Pick one project" and "This dashboard is set to All shops, which combines several projects. Choose one in Data from."
    And no widget runs, and nothing is said of the projects it combines
    And it offers no "Add a widget" and opens no widget editor, while its Data from picker stays
    When I press "Change data" and pick "Ops"
    Then the notice goes, the widgets read "Ops", and "Add a widget" is back
    And a board on an ordinary project, or on a project I cannot read, opens as before
    # Evidence: screenshots before and after, and the runs' params

  @integration
  Scenario: A member who may only view a board on a combined project is told who can fix it
    Given a board I may only view whose stored Data from is "All shops"
    When I open it
    Then it says "This dashboard can't show a combined project" and "This dashboard is set to All shops, which combines several projects. Someone who can edit it can choose one."
    And it offers no control to change it, and no widget runs
    # Evidence: a screenshot as that member

  @integration
  Scenario: A board on a combined project waits to know if Data from can be changed
    Given a board I may edit whose stored Data from is "All shops"
    When I open it before it is known whether the organization's Dashboards area is on
    Then it shows neither "Pick one project" nor "This dashboard can't show a combined project"
    When the area is known to be on
    Then it says "Pick one project"

  @integration
  Scenario: A board on a combined project says when Data from can't be changed
    Given a board I may edit whose stored Data from is "All shops"
    And the organization's Dashboards area, which brings the Data from picker, is off
    When I open it
    Then it says "This dashboard can't show a combined project" and "This dashboard is set to All shops, which combines several projects. Changing Data from isn't available for your organization right now."
    And it offers no "Change data"

  @integration
  Scenario: Only a member who may edit the board can change Data from
    Given a board I may only view
    Then its header shows "Data from <source>" as text, with no picker
    And a Data from change I send is refused with "permission_denied", and the board is unchanged
    # Evidence: a screenshot of the header, and the quoted refusal

  @integration
  Scenario: A failed Data from change leaves the board as it was
    When I pick a source and the save fails
    Then the header and the widgets keep the old source, and an error says the change was not saved
    # Evidence: a screenshot with the call blocked

  @integration
  Scenario: A board stored before Data from could be picked reads as before
    Given boards of every home product and scope, stored before this change
    Then each reads what it read before, and its header names the same source as before
    # Evidence: the runs' params before and after the change, for each kind of board

  @integration @unimplemented
  Scenario: Langy changes Data from when asked
    Given a board I may edit, with Langy open on it
    When I ask Langy to use data from "Ops"
    Then Langy answers that the board now reads from "Ops", and the header reads "Data from Ops"
    And Langy follows the picker's rules: asked for a source I may not read, it says so and the board is unchanged
    # Evidence: screenshots of the chat and the header, and the board read after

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
    And under "Gateway traffic" a widget naming projects runs nothing; under "Governance" it narrows inside them
    # Evidence: the runs' params as the colleague, an organization admin

  @integration
  Scenario: Sharing a board that reads my coding agents warns first
    Given my Only me board whose Data from is "Your coding agents"
    When I pick Organization in its "Who can see it" control
    Then a dialog asks "Share with everyone in Acme?"
    And it says "The charts read your coding agents. Only you can read them."
    And it warns "Other members see the layout with no data. Pick data they can read to show them the charts."
    And it offers Cancel, "Change data" and "Share anyway"
    When I press Cancel
    Then the board stays Only me
    When I press "Change data"
    Then the board stays Only me and its Data from picker opens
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
    Given my Organization board whose Data from is "Your coding agents"
    When the colleague opens it
    Then its header reads "Data from Its owner's coding agents"
    And in place of the charts it says "You can't read this dashboard's data" and "It reads its owner's coding agents, which only they can read. Duplicate it to use your own."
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
    And that copy's widgets name no projects, while any other copy's widgets keep the ones they name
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
    Then an error says "Pick one project first" and "A dashboard can't read a project that combines several projects. Pick one project first."
    And the copy is refused before anything is written
    # Evidence: a screenshot of the error, and the library after

  # ---- Item 9: "All your data" ----
  # It reads Gateway traces in the governance project, with no security review (ADR-003,
  # Revisions): it includes Gateway for a member who may see Gateway.
  @integration
  Scenario: "All your data" is the first entry of Data from
    When I open Data from on a board I may edit
    Then its first entry is "All your data", "Your coding agents, every project you can read, Gateway, Governance"
    # Evidence: a screenshot of the picker

  # Built: my projects and my own coding agents. Unbuilt: the Gateway read in the governance
  # project (dashboards-organization-area.feature), so no Gateway or Governance row is read yet.
  @integration @unimplemented
  Scenario: A board reading "All your data" mixes every source I can read
    Given my board whose Data from is "All your data"
    When I open it
    Then its header reads "Data from All your data"
    And its widgets read my coding agents, every project I can read, the Gateway traffic of the keys I can see, and Governance where I may open it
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
