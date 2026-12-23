Feature: One mark per sign-in provider, shared by every screen that names one
  As someone choosing or linking a way to sign in
  I want each provider to wear the same mark on the sign-in screen and in settings
  So that I recognise it at a glance, and never meet a guessed logo

  @integration
  Scenario: A known provider wears its own mark at the size it is given
    Given the Google, GitHub, GitLab, Microsoft and Claude providers
    When each provider's mark renders at 18 pixels
    Then its box and its drawing are both 18 pixels wide and tall

  @integration
  Scenario: A provider with no mark of its own wears the neutral key
    Given a provider the design system holds no mark for
    When its mark renders
    Then it draws the neutral key, never another provider's logo
