Feature: Langy panel layout modes

  The Langy panel has two user-picked layouts: a sidebar dock attached to the
  right edge that reserves room so page content is never covered (the
  default), and a floating card that overlays the page. The floating card overlays content, so it
  can afford to be wide; the docked sidebar takes its width FROM the page for
  as long as it is open, so it runs narrower and denser, on a laptop screen
  the page must keep enough room to work in.

  The app shell draws its content as a rounded card on the gray page ground:
  the header bar spans the full width on gray, and the content card below it
  has a rounded top-left corner with a muted hairline. When Langy docks
  inside that shell it joins the same language: the content card also rounds
  its top-right corner, and Langy becomes a SECOND card, same surface, same
  radius, same hairline, separated from the first by a strip of the page
  ground, starting below the header exactly like the content card does. The
  app header keeps the full viewport width, so there is no second header
  line to mis-align with. Pages that do not use the app shell (full-screen
  tools like the studio) keep the flush full-height dock: they have no gray
  ground or rounded card for Langy to pair with.

  Background:
    Given I am signed in with access to a project that has Langy

  Scenario: The docked sidebar is narrower than the floating card
    Given the Langy panel is open in floating mode
    When I switch the panel to sidebar mode
    Then the panel docks to the right edge at a narrower width than the floating card
    And page content shifts left so nothing sits under the panel

  Scenario: The docked sidebar is denser than the floating card
    Given the Langy panel is open in sidebar mode
    Then the conversation column uses tighter padding and message spacing than floating mode

  Scenario: Docking inside the app shell makes Langy a second content card
    Given a page that uses the app shell
    When the Langy panel opens in sidebar mode
    Then the panel starts below the app header, aligned with the content card's top edge
    And its top-left corner is rounded with the same radius as the content card
    And its edges facing the page carry the same muted hairline as the content card

  Scenario: The content card rounds its right corner while Langy is docked
    Given a page that uses the app shell
    When the Langy panel opens in sidebar mode
    Then the content card gains a rounded top-right corner and a right hairline
    And a strip of the page ground separates the two cards

  Scenario: The app header spans the full width while Langy is docked
    Given a page that uses the app shell
    When the Langy panel opens in sidebar mode
    Then the header bar keeps the full viewport width above both cards
    And only the content area below it reserves room for the docked panel

  Scenario: Pages without the app shell keep the flush dock
    Given a full-screen page that does not use the app shell
    When the Langy panel opens in sidebar mode
    Then the panel docks flush to the viewport edge at full height
    And the page reserves the panel's width so content is not covered

  @integration
  Scenario: A full-height page still fills the content card around the dock wrapper
    Given a page that uses the app shell and draws itself at full height, like the prompt playground
    When the page renders, with the Langy panel open or closed
    Then the page fills the content card down to the bottom of the viewport
    And it does not collapse to the height of its own content

  Scenario: Closing the dock returns the page to full width
    Given the Langy panel is open in sidebar mode
    When I close the panel
    Then page content reclaims the full viewport width
    And the content card extends back to the viewport edge without right rounding

  # The morph idiom is not only panel-to-panel. The home page's lit block is
  # an ORIGIN for it: its composer is the same object as the panel's, so
  # sending from home seats that object into whichever layout is in use rather
  # than opening the panel beside a box that just vanished. The travel itself
  # is specified in specs/home/langy-home-morph.feature.

  Scenario: The home page's composer is an origin for the panel's morph
    Given the Langy home renders and the panel is closed
    When I send a question from the home page's composer
    Then the panel opens in whichever layout I use
    And the composer seats itself on that panel's floor as one continuous object
    And the panel is not remounted, so nothing in flight is torn down

  # Opening a drawer does something DIFFERENT per layout, so docked and
  # floating stay visibly distinct.

  Scenario: A drawer turns the DOCKED panel into its floating companion
    Given the Langy panel is open in sidebar mode
    When a right-anchored drawer opens
    Then the panel MORPHS in place to the right edge as a floating card: it grows taller and lifts above all content, it does not slide off-screen and back
    And the companion card wears exactly the drawer's chrome: height, radius, hairline, material and shadow
    And the drawer keeps its own slide-in but starts from BEHIND the companion card, which sits above it at a higher z-index
    And a strip of space separates the two cards, both above all content
    And the page content reclaims the dock's reserved width underneath

  Scenario: A drawer makes the FLOATING panel dodge to the left
    Given the Langy panel is open in floating mode
    When a right-anchored drawer opens
    Then the floating panel hops to the LEFT corner, out of the drawer's way
    And the drawer keeps the full right edge, it does not yield
    And the drawer's entrance is held back briefly so the panel clears out first
    And the panel keeps its own Close, the two cards being far apart

  @integration
  Scenario: A drawer waits for a FLOATING Langy to move aside
    Given Langy is open as a FLOATING card
    When a drawer opens
    Then the drawer waits for the card to move aside before it slides in

  @integration
  Scenario: A drawer does not wait for a Langy that is docked, closed or not installed
    Given Langy is open and docked, closed, or not installed
    When a drawer opens
    Then the drawer slides in at once

  @integration
  Scenario: Langy changing after a drawer opened does not change whether it waits
    Given a drawer has opened beside a FLOATING Langy, or beside a Langy that is not floating
    When Langy then closes, or starts floating
    Then the drawer keeps the choice it made when it opened

  @unit
  Scenario: The floating panel returns to the right only after the drawer has left
    Given the floating panel is dodging an open drawer on the left
    When the drawer closes
    Then the drawer leaves the right edge first while the panel holds its corner
    And the panel glides back to the right only after a beat

  Scenario: Closing the drawer sends the docked companion back to its dock
    Given the Langy panel is riding beside an open drawer
    When the drawer closes
    Then the panel morphs back to where it was before the drawer opened
    And the dock's room is reserved again

  Scenario: Closing Langy mid-ride returns the drawer to the edge
    Given the Langy panel is riding beside an open drawer
    When the panel closes
    Then the drawer returns to the viewport's right edge

  # Regression: a phone-only full-screen margin, conditioned on a media query,
  # silently beat the yield on wide screens and left the drawer under Langy.
  @regression @integration
  Scenario: An open drawer sits beside the open Langy panel instead of under it
    Given the Langy panel is open in sidebar mode on a wide screen
    When a right-anchored drawer opens, such as the trace drawer
    Then the drawer's right edge sits left of the panel, with a strip of space between the two cards
    And on a phone the drawer still fills the screen as a sheet

  @regression @integration
  Scenario: A drawer opening beside a widened dock keeps the default gap
    Given I widened the docked Langy panel beyond its default width
    When a right-anchored drawer opens
    Then the panel drops to its default width beside the drawer
    And the gap between them stays the default 12px strip rather than growing with the dock width

  # Regression: a widget's enlarged view ran under a widened dock and its chart was cut off.
  @regression @integration
  Scenario: A companion dialog beside a widened dock clears the live width
    Given I widened the docked Langy panel beyond its default width
    When a companion dialog opens, such as a dashboard widget's enlarged view
    Then the panel keeps its widened width beside the dialog, while that leaves the dialog its minimum room
    And the dialog centres in the room left of the widened panel, sized to fit there
    When the dialog closes
    Then a drawer opened next still yields only the default dock width

  @regression @integration
  Scenario: A drawer open with a companion dialog keeps the default gap
    Given I widened the docked Langy panel beyond its default width
    And a companion dialog is open
    When a right-anchored drawer opens
    Then the panel drops to its default width beside the drawer
    And the drawer and the dialog both yield only the default dock width

  # Regression: the panel sits above a companion dialog, so a dock wider than the window less the
  # dialog's room covered all but a sliver of it (at 1280px, a 1053px dock left 214px showing).
  @regression @integration
  Scenario: A companion dialog beside the widest dock keeps its minimum room
    Given I widened the docked Langy panel as far as it goes, to the viewport less 24px
    When a companion dialog opens
    Then the panel narrows to the window less the narrowest dialog width and its margins (480px)
    And the dialog keeps that room beside the panel, never under it
    When I widen the window
    Then the panel and the dialog's room follow the window
    When the dialog closes
    Then the panel returns to the width I dragged it to

  # Regression: on a window under 800px the dock held its 320px minimum but the dialog still left
  # room for a 392px dock, so it was squeezed although the panel had shrunk.
  @regression @integration
  Scenario: A companion dialog on a window under 800px sits beside the dock at its minimum
    Given the window is narrower than 800px, the dock's 320px minimum plus the dialog's 480px room
    And the docked Langy panel is open
    When a companion dialog opens
    Then the panel holds at its 320px minimum width rather than the window less 480px
    And the dialog takes all the room left of the panel, less than 480px, never under it

  @integration
  Scenario: The docked companion keeps its own Minimise
    Given the Langy panel is riding beside an open drawer as the docked companion
    Then the panel's header still shows its Minimise control
    And the drawer keeps its own close

  # The closed state is a PEEK of the panel itself, not a separate launcher —
  # see specs/langy/langy-peek-dock.feature for its states and geometry.
  Scenario: The minimised peek dodges the drawer
    Given the Langy panel is minimised in floating mode and a right-anchored drawer is open
    Then the peek sliver rests along the bottom-LEFT edge, clear of the drawer and the table pager

  # The conversation column dissolves into the panel edges with a soft mask so
  # scrolled-off content never hard-clips against the header or composer seams.
  Scenario: The conversation fades at the top only once messages are scrolled off above
    Given the Langy panel is open on a conversation taller than its viewport
    When the conversation sits at the very top
    Then the first message is fully opaque with no fade above it
    When part of the conversation is scrolled off above
    Then the column dissolves under the header with a soft fade

  # The panel's width is the user's to set. The free edge of the floating card
  # and of the docked sidebar is a drag handle; the drawer companion keeps the
  # dock width so the drawer beside it never has to move.

  @integration
  Scenario: Dragging the free edge resizes the panel
    Given the Langy panel is open in sidebar mode or floating mode
    When I drag the panel's resize handle toward the page
    Then the panel follows the pointer and grows by the distance I dragged
    And the width is saved once, when I release the handle
    And the docked sidebar's page reservation follows the new width

  @integration
  Scenario: A floating card that dodged to the left corner is dragged from its right edge
    Given a drawer is open and the floating card has moved to the left corner
    When I drag the card's resize handle toward the page
    Then the card grows by the distance I dragged

  @unit
  Scenario: The width stays within a usable range
    Given a viewport of a known width
    When I drag the panel narrower than its minimum or wider than its maximum
    Then the width stops at the minimum, which keeps the composer usable
    And it stops at the maximum, the width the window can show (the window minus its edge gutter)

  @unit
  Scenario: A window resize re-clamps the chosen width
    Given I chose a wide panel on a large window
    When the window becomes narrower than my chosen width allows
    Then the panel shrinks to the new maximum without forgetting my choice

  @integration
  Scenario: The handle resizes from the keyboard
    Given the resize handle has focus
    When I press the arrow key that points toward the page
    Then the panel grows by one step and is saved
    And the arrow key pointing away shrinks it
    And the handle reports its current, minimum and maximum width as a separator

  @integration
  Scenario: Double-clicking the handle restores the default width
    Given I have resized the panel
    When I double-click the resize handle
    Then the panel returns to the default width for its layout
    And the stored choice is forgotten

  @unit
  Scenario: Each layout remembers its own width across reloads
    Given I resized the floating card and the docked sidebar to different widths
    When the page reloads
    Then each layout opens at the width I chose for it
    And a stored value that is not a usable number is ignored

  @integration
  Scenario: The handle is absent while the panel is minimised or beside a drawer
    Given the Langy panel is minimised to its peek, or riding beside a drawer
    Then the panel shows no resize handle
