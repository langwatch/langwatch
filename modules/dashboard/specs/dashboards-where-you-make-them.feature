Feature: A dashboard belongs where you make it
  As a member of an organization
  I want a new dashboard to stay in the product I made it in, and each widget to say whose data it shows
  So that I find a dashboard where I left it and never wonder where a figure comes from

  # Source: owner, 2026-12-23, and the picture he agreed to. ADR-004 holds the decisions. Where this
  # file and dashboards-v2, dashboards-v4 or dashboards-organization-area differ, this one wins.

  Background:
    Given an organization "Acme" with projects "Support bot" and "Docs helper", where Dashboards is on
    And I read both projects and may create and edit dashboards in both, unless a scenario says otherwise

  # ---- 1 and 2: where it belongs, and who can see it ----
  @integration
  Scenario: A dashboard made in a project belongs to that project
    When I press "+" by Dashboards in the "Support bot" sidebar
    Then the dialog's Product reads "Support bot", and I cannot change it
    And "Who can see it" offers Project, Organization and Only me, with Project picked
    And it says "Shows in the Support bot menu."
    When I press Create
    Then the dashboard is stored in "Support bot" and its sidebar lists it
    And with no right to create in "Support bot", no "New dashboard" is offered there

  @integration
  Scenario: A dashboard made at the top of Dashboards belongs to no product
    When I press "New dashboard" on "/dashboards", or "+" in the Dashboards sidebar
    Then the dialog's Product is blank, and I cannot fill it in
    And "Who can see it" offers Only me and Organization, with Only me picked
    And it says "Shows only under Dashboards."
    When I press Create
    Then the dashboard is stored with no product and opens at "/dashboards/<id>"

  @integration
  Scenario: A dashboard made in Coding agents, Gateway or Governance belongs to that product
    When I press "+" by Dashboards in one of those sidebars
    Then the dialog's Product names it, and I cannot change it
    And "Who can see it" offers Organization and Only me, since none of them has projects
    And in Coding agents Only me is picked, and it is stored in my own personal project

  @integration
  Scenario: Coding agents waits for my personal project before it creates
    Given I press "+" by Dashboards in Coding agents, with "Support bot" in view
    When my personal project is still being read
    Then the dialog says so and Create is disabled
    When that read fails
    Then the dialog says so with "Retry", and Create stays disabled until a retry finds it
    And with no personal project I can create in, it says that, and never uses "Support bot"
    And who can see it is offered from what I may do in my personal project

  @integration
  Scenario: The New dashboard dialog fits a phone and a laptop
    When I open New dashboard at 390 and at 1280 pixels wide
    Then every field, choice and button is inside the dialog, and the dialog is inside the window
    And nothing scrolls sideways

  @unit
  Scenario: A dashboard with no product cannot be shared with a project
    Given a dashboard with no product
    Then it can be Only me or Organization
    And making it, or setting it, to Project is refused and nothing is written

  # The project that stores a dashboard with no product decides who may edit it, as it does for
  # every other dashboard. No screen names it.
  @unit @integration
  Scenario: A dashboard is stored with no product and read back with none
    When a dashboard is made with no product
    Then every read of it answers no product
    And one made without saying a product is still LLM Ops

  @unit @integration
  Scenario: A sidebar says where a dashboard belongs and who can see it
    Given "Support bot" has a Project dashboard, and stores an Organization one with no product
    And Gateway has an Organization dashboard of a project I cannot read
    When the sidebars list them
    Then the first opens in "Support bot" and says it is shared with "Support bot"
    And the second opens under "/dashboards" and the third in Gateway, each shared with the organization
    And neither names a project, not even the one that stores it

  @unit @integration
  Scenario: A dashboard with no product is listed only under Dashboards
    Given a dashboard with no product and one made in "Support bot"
    Then the Dashboards sidebar lists the first alone
    And no product's sidebar, and no "Add existing", lists the first
    And "/dashboards" lists both, the first with its Product cell blank
    And the first offers no "Move to product…"

  # Owner: "if someone adds a dashboard to a project you're in in llm ops, you see it, voila, done".
  # The My dashboard made on opening Dashboards was missing until a reload (app check, 2026-12-25).
  @integration
  Scenario: A dashboard I make is in the sidebar at once
    Given the "Support bot" sidebar lists its dashboards
    When I open "Support bot"'s Dashboards and my My dashboard is made there
    Then the sidebar lists it with no reload, marked as the page I am on
    And so it does for one I make with "New dashboard", "Use this template" or "Duplicate"

  @integration
  Scenario: A dashboard still being stored when I leave is in the sidebar once it is
    Given I open "Support bot"'s Dashboards and my My dashboard is being made there
    When I open another page before it is stored
    Then the sidebar lists it once it is, and I stay on the page I opened

  @integration
  Scenario: A sidebar row's icon says who can see the dashboard
    Given the "Support bot" sidebar lists an Only me, a Project and an Organization dashboard
    Then the Only me one has a lock, the Organization one a building, and the Project one the plain icon
    And hovering each says the same in words

  @integration
  Scenario: Who can see a dashboard is said in its sidebar link, with no mouse needed
    Given the "Support bot" sidebar lists an Only me, a Project and an Organization dashboard
    Then a screen reader hears each one's name, then who can see it
    When I reach a row with the keyboard
    Then a tooltip says the dashboard's full name and who can see it

  # A product's sidebar said "Dashboards" twice: an entry under its first page, and this heading.
  @integration
  Scenario: A product's Dashboards heading opens the full Dashboards page
    Given the "Support bot" sidebar is open and I can reach Dashboards
    Then the "Dashboards" heading over its list is a link to "/dashboards", and no other entry is
    And I can reach the link with the keyboard, and a tooltip says "All dashboards"
    And it is there while the list loads, and when the list does not load

  @integration
  Scenario: The Dashboards entry stays where no heading can open the page
    When the sidebar has no list of the product's own
    Then a "Dashboards" entry under the first page opens the full page
    But where I can't reach Dashboards there is no entry, and the heading is not a link

  # The icon stood second while the open menu has Dashboards last (app check, 2026-12-24).
  @integration
  Scenario: The icon column keeps Dashboards where the open menu has it
    Given the "Support bot" or Coding agents sidebar shows only its icons
    Then the icons are in the order of the open menu, "Dashboards" last
    And the "Dashboards" icon opens the full page
    When the menu slides out over the page
    Then the "Dashboards" heading takes the icon's place, and no other entry is
    But an icon I am on with the keyboard stays until I move on
    And where Dashboards is not on for the organization its icon stays under the first page

  # The project that stores a dashboard with no product is not where it belongs.
  @unit @integration
  Scenario: A dashboard with no product is never a project's My dashboard
    Given I made a dashboard with no product and named it "My dashboard"
    Then it is not marked as my My dashboard in the project that stores it
    And opening that project's Dashboards opens or makes the project's own My dashboard
    And a member who cannot make dashboards is not sent to it either
    And its own link still opens it

  # Quick Search opens the project in view's Dashboards, my personal project's in Coding agents. The
  # My dashboard made there was filed under LLM Ops, and no product's sidebar listed it.
  @integration
  Scenario: Opening Dashboards in my personal project makes no dashboard there
    Given Dashboards is on for my organization and I have no My dashboard in my personal project
    When I open my personal project's Dashboards
    Then the full Dashboards page opens and no dashboard is made
    And the same happens when it can't be read whose project it is
    But in a team's project one My dashboard is made and opens
    And with Dashboards on for the project alone, one is made in my personal project as before
    And a My dashboard I already have in my personal project still opens

  @integration
  Scenario: A sidebar lists five dashboards, then all of them
    Given 14 dashboards belong to "Support bot"
    Then its sidebar lists five, then "Show all 14"
    When I press it
    Then it lists all 14, then "Show less"

  # ---- 3 and 5: the header names no source, every widget does ----
  @integration
  Scenario: The dashboard header has no Data from
    When I open any dashboard, as an editor or a viewer
    Then its header has no "Data from", neither a button nor text

  @unit @integration
  Scenario: Every widget says which project its data comes from
    Given a dashboard of "Support bot" with a widget naming no project and one naming both projects
    Then the first says "Project: Support bot"
    And the second says "Projects: Support bot, Docs helper"
    And a widget of a From LangWatch dashboard says the project in view
    And opened at the organization level, it says the project its widgets are read in

  @unit
  Scenario: A widget reading everything I can see says so
    Given a dashboard whose saved Data from is "All your data", or an old Gateway or Governance one
    Then a widget naming no project says "Projects: all projects you can see"

  @unit
  Scenario: A widget never names a project I cannot see
    Given a widget naming "Support bot" and a project I cannot read
    Then it says "Projects: Support bot, a project you can't see"
    And while my projects are still loading it says nothing it does not know
    And when they fail to load it says "Projects: couldn't load"

  # ---- Saved Data from: nobody's figures change ----
  @unit @integration
  Scenario: A Data from saved before it left the screen is still read
    Given a dashboard of "Support bot" whose saved Data from is "Docs helper"
    When I open it
    Then its widgets that name no project still read "Docs helper", and each says so
    And one whose Data from was never picked reads what it read before

  # This was refused as "Outside this board's Data from", and only the picker could widen it.
  @unit @integration
  Scenario: A widget reads the projects it names, whatever was saved with the dashboard
    Given a dashboard whose saved Data from is "Docs helper"
    When a widget names "Support bot"
    Then it reads "Support bot"

  # A widget is refused whole, so part of its figures is never taken for all of them. The notice for
  # a combined project still stands for the whole dashboard.
  @unit @integration
  Scenario: A saved Data from I cannot read refuses only the widgets that use it
    Given a dashboard whose saved Data from is another member's coding agents
    And one widget names "Support bot", one names no project, and one does both
    When I open it
    Then the first reads "Support bot", if the server lets me
    And the other two run nothing, and each says it uses coding agents only their owner can read
    And a notice says I can't read some of this dashboard's data, and offers "Duplicate with my data"
    And where every widget names its projects there is no notice

  @integration
  Scenario: A copy keeps the projects its widgets name
    Given a dashboard whose saved Data from is another member's coding agents
    And one widget names "Support bot" and one names no project
    When I press Duplicate
    Then in the copy the first still names "Support bot", and the second reads my own coding agents
    When the server refuses me a project a widget names
    Then an error says so, and no copy is left
    But "Duplicate with my data" makes a copy whose widgets all read my own coding agents

  # As one made from the Coding agents "+" is, so the two products' data stays apart.
  @integration
  Scenario: A copy of a Coding agents dashboard is kept in my personal project
    Given a Coding agents dashboard, and "Support bot" in view
    When I press Duplicate, or "Duplicate with my data" on a colleague's
    Then the copy is stored in my own personal project, and numbered past the names there
    When my personal project can't be read, or I have none I can create in
    Then nothing is made, "Support bot" is not used in its place, and an error says why

  # A custom role may create dashboards and not delete them.
  @integration
  Scenario: A copy that can't be completed leaves nothing
    Given I may create dashboards but not delete them
    When I duplicate a dashboard with a widget naming a project I can't read, or a combined project
    Then an error says so, and no dashboard was made
    When a widget is refused after the copy was made, and the copy can't be removed
    Then an error says the copy is incomplete and still there

  # ---- 4: which project a new widget reads ----
  @unit @integration
  Scenario: A new widget on a Coding agents dashboard reads coding agents
    Given a Coding agents dashboard whose saved Data from is my coding agents, stored in "Support bot"
    When I add a widget from the catalogue
    Then the widget names no project, so it reads my coding agents like the others
    And its card says "Project: Your coding agents"

  # A combined project holds no data of its own, so a widget on one would count zero.
  @unit @integration
  Scenario: A widget is never put on a combined project
    Given I am an organization admin who reads "All shops", which combines "Shop" and "Workshop"
    When I pick the project a new widget or a query reads
    Then "Shop" and "Workshop" are offered, and "All shops" is not
    When I save a widget naming "All shops"
    Then it is refused as a combined project, and nothing is stored
    But a widget that already names "All shops" says so on its card, and any other edit of it saves

  @unit @integration
  Scenario: A widget from the catalogue or Langy reads the project I am in
    When I add a widget from the catalogue or a template in "Support bot"
    Then it reads "Support bot"
    And where the dashboard's saved Data from is another project, the widget names "Support bot"
    And Langy is told to name it too

  @integration
  Scenario: With no product, I pick the project before adding a widget
    Given a dashboard with no product
    When I open "Add a widget"
    Then no widget can be added, nor "I'll build it myself" opened, until I pick a project
    When I pick "Docs helper" and a widget
    Then the widget names "Docs helper", and its card says so
    And with only one project to pick, it is picked already

  # The catalogue's widget named no project and was refused at once, while the editor's silently named
  # the project in view. A source that can be used is still followed, and a refused widget stays so.
  @unit @integration
  Scenario: With saved data I can't use, I pick the project before adding a widget
    Given a dashboard whose saved Data from is another member's coding agents
    When I open "Add a widget", or the address of its editor on a new widget
    Then I am asked for the project first, as on a dashboard with no product
    And nothing is added, previewed or saved until I pick one
    When I pick "Docs helper"
    Then the widget I add or save names "Docs helper"
    And Langy is told to ask which project a new widget reads
    But an editor already open keeps its draft when the saved data stops being usable

  # "I'll build it myself" opens the editor at its own address, which can be bookmarked or reloaded.
  @integration
  Scenario: With no product, an editor opened by its address waits for a project
    Given a dashboard with no product
    When I open the address of its editor on a new widget, or reload it
    Then I am asked for the project first, and nothing previews or saves until I pick one
    When I pick "Docs helper"
    Then the editor opens, and the widget I save names "Docs helper"
    And with only one project to pick, the editor opens on it

  @integration
  Scenario: The editor previews and saves the same projects
    Given the widget editor open on a dashboard with no product
    Then each query's projects row, its preview and what Save stores name the same projects
    When I add a query beside one that names "Docs helper"
    Then the new query's row names "Docs helper" before I save
    And saving only a new title leaves every query's projects as they were

  # Removing it used to make the query read the project that stores the dashboard, which nobody picked.
  @integration
  Scenario: With no product, the last project of a query can't be removed
    Given the widget editor open on a dashboard with no product
    And a query naming only "Docs helper"
    Then its remove button is off, but the keyboard still reaches it
    And hovering it, reaching it or a screen reader says to add another project first
    When I add "Support bot"
    Then either of the two can be removed

  @integration
  Scenario: In a product, removing a query's last project leaves it to the dashboard
    Given the widget editor open on a dashboard of "Support bot", on a query naming only "Docs helper"
    When I remove "Docs helper"
    Then the row says the dashboard's own project, the preview reads it, and Save names none

  # Without this the preview read the project in view, and the saved widget something else or nothing.
  @unit @integration
  Scenario: The editor never previews a project the widget would not read
    Given a dashboard whose saved Data from is another member's coding agents
    When I open the editor, or its address, on a widget naming no project
    Then nothing runs, by itself or with Run, and the preview and the projects row say why
    And while what I may read is still being read the editor shows a spinner and runs nothing
    And when what the dashboard reads changes the preview is drawn again on it

  @integration
  Scenario: The editor says when a query follows the dashboard's saved data
    Given a dashboard of "Support bot" whose saved Data from is "Docs helper"
    When I open the editor on a widget naming no project
    Then its projects row says "Docs helper (this dashboard's saved data)"
    And until my projects are read it says it is loading, not that I can't see one

  @integration
  Scenario: The project choice says when projects are loading, missing or not loaded
    When I am asked for the project a new widget or template reads
    Then it says my projects are loading until they are read
    And with none to pick it says so
    And when they fail to load it says so, with "Retry"

  @integration
  Scenario: With no product, I pick the project before using a template
    When I open the templates on "/dashboards/templates" or on an empty dashboard with no product
    Then no template can be added until I pick a project
    When I pick "Docs helper" and add one
    Then its widgets name "Docs helper"
    And on "/dashboards/templates" the new dashboard has no product and is Only me

  @unit
  Scenario: Langy asks which project where the dashboard has none
    When I ask Langy about a dashboard with no product
    Then it is told to ask which project a new widget reads, and to name that project in it

  # ---- 6: the star ----
  # Where Dashboards is on for one project only, or the organization's flag cannot be read, the
  # older sidebars are drawn. They still offer Pin, since LLM Ops lists only pinned dashboards there.
  @integration
  Scenario: No screen stars a dashboard
    Given Dashboards is on for my organization, and I starred dashboards before
    When I open "/dashboards", a dashboard's menu or any sidebar
    Then nothing shows a star, "Star on…", "Add to sidebar" or "Remove from sidebar"
    And my stars stay stored

  # ---- Leaving a dashboard ----
  @integration
  Scenario: After adding a widget, switching product shows the new page
    Given a dashboard open in one product
    When I add a widget and then switch to another product
    Then the other product's page shows in place of the dashboard
