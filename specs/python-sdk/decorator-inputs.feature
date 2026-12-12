Feature: Decorated function inputs reflect the arguments supplied by the caller
  As an agent developer inspecting a trace
  I want trace and span inputs to preserve variadic positional arguments
  So that the recorded input matches the function invocation

  @unit @regression
  Scenario: Variadic arguments stay grouped without occupying keyword-only parameters
    Given a trace or span decorator on a sync, async, generator, or async generator function
    When the caller supplies a positional-only argument and multiple variadic arguments
    Then the recorded input contains every variadic argument under its parameter name
    And only explicitly supplied keyword arguments are recorded

  @unit
  Scenario: Ordinary positional and keyword arguments retain their recorded shape
    Given a trace or span decorator on a function with positional and keyword arguments
    When the caller also supplies extra keyword arguments
    Then the recorded input retains the existing flat keyword representation

  @unit
  Scenario: Omitted defaults and empty variadic arguments stay absent
    Given a trace or span decorator on a function with default and variadic arguments
    When the caller supplies only an extra keyword argument
    Then the recorded input contains only that keyword argument

  @unit @regression
  Scenario: Decorated methods preserve variadic inputs without recording self
    Given a trace or span decorator on an instance method
    When the caller supplies multiple variadic arguments
    Then the recorded input contains the variadic arguments without self
    And the span name identifies the class and method

  @unit
  Scenario: Explicit input and disabled capture take precedence over automatic capture
    Given a trace or span decorator with explicit input or disabled input capture
    When the caller supplies variadic arguments
    Then the recorded input follows the explicit capture setting

  @unit @regression
  Scenario: Dispatched calls can accept more arguments than the advertised signature
    Given a trace or span decorator on a single-dispatch function
    When the selected implementation accepts an additional positional argument
    Then the function returns its result without an input-capture error
    And input capture retains its previous behavior or follows the explicit setting
