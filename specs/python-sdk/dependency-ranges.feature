Feature: Python SDK dependency ranges admit only versions it imports under
  As a developer who runs `pip install langwatch`
  I want a fresh install to resolve dependencies the SDK actually works with
  So that `import langwatch` never fails because an upstream major shipped

  Background: a fresh install is unlocked.
    pip ignores our uv.lock and takes the newest version each declared range
    admits. The prompts module supports python-liquid 2 and 3. Keep the
    minimum at the first release without the known advisories and exclude
    future majors until tested.

  @unit
  Scenario: The Python SDK supports python-liquid 2 and 3
    Given the SDK's declared dependencies
    When the python-liquid requirement is read
    Then it admits 2.2.1, the newest 2.x and 3.0.0
    And it refuses 2.2.0, which carries the 2.2.1 advisories
    And it refuses 4.0.0
