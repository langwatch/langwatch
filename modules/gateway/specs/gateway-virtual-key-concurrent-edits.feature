Feature: Two people edit one virtual key at the same moment
  Every update of a virtual key writes its whole list of attached guardrails. An update may name the
  revision of the key it was made from. The gateway then refuses it when the key was saved since,
  so an update that names a revision never removes a guardrail saved since.

  Rule: The update names the revision it was made from

    @unit
    Scenario: The second of two updates from one revision is refused
      Given two people who read a virtual key at the same revision
      When each attaches a guardrail and both save
      Then the second save is refused with "virtual_key_changed"
      And the key keeps the first person's guardrail

    @integration
    Scenario: Two updates saved at the same moment leave one refused
      Given two updates that name the same revision
      When Postgres runs both at once
      Then one is saved and the other is refused with "virtual_key_changed"

    @unit
    Scenario: A key revoked since it was read is refused as changed
      Given a virtual key that was revoked since it was read
      When an update names the revision from before
      Then it is refused with "virtual_key_changed"
      And an update that names the current revision is refused because the key is revoked

    @unit
    Scenario: An update that names no revision is saved as before
      Given a virtual key that was saved since a script read it
      When the script updates the key and names no revision
      Then the update is saved

  Rule: The guardrail drawer and the key's Guardrails section try once more

    @integration
    Scenario: A guardrail created for a key is attached beside a colleague's
      Given the guardrail drawer was opened from a virtual key
      And a colleague attaches a guardrail to that key while the drawer saves
      When the save is refused with "virtual_key_changed"
      Then the key is read again and keeps both guardrails

    @integration
    Scenario: A second refusal in the drawer is shown
      Given the guardrail drawer was opened from a virtual key that keeps changing
      When the save is refused twice
      Then the drawer stays open, says the key changed and offers to turn the guardrail on

    @integration
    Scenario: The Guardrails section applies only what was ticked to the key as it is now
      Given a virtual key page where one guardrail was turned on and another turned off
      And a colleague attached a guardrail this page does not list yet
      When the save is refused with "virtual_key_changed"
      Then the key is read again and keeps the colleague's guardrail beside both changes

    @integration
    Scenario: A second refusal in the Guardrails section is shown
      Given a virtual key page whose key keeps changing
      When the save is refused twice
      Then the page says the key changed and nothing more is sent

    @integration
    Scenario: What was ticked stays after a second refusal
      Given a virtual key page that shows the key as a colleague saved it
      When this person's save is refused twice
      Then the guardrails this person ticked are still ticked
      And saving again applies them beside the colleague's

    @integration
    Scenario: What was ticked stays after the key was saved for another reason
      Given a virtual key page with a guardrail ticked and not yet saved
      When the key is renamed and the page reads it again
      Then the guardrail is still ticked and can be saved

    @integration
    Scenario: What was ticked never moves to another key
      Given a virtual key page with a guardrail ticked and not yet saved
      When the page goes straight to another virtual key
      Then the tick is not carried to that key

    @integration
    Scenario: A key that moved to another project is not saved again
      Given a virtual key page whose key moves to another project during the save
      When the save is refused with "virtual_key_changed"
      Then nothing more is sent and the key keeps the other project's guardrails
