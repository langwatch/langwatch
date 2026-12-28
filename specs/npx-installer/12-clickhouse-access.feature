Feature: The bundled ClickHouse lets LangWatch provision its query access
  As a user who just ran `npx @langwatch/server`
  I want dashboards, the SQL workbench and Instant Evals to work on a fresh install
  So that the bundled ClickHouse behaves like the chart's

  At boot the app provisions LWQL: it creates ClickHouse users and roles and a named
  collection as the bundled server's default user. That user needs access management, a
  writable access storage and named collection control, and the server must accept the
  `custom_` settings LWQL tags its profiles and queries with, as the chart's ClickHouse does.

  @unit
  Scenario: The default user may create users, roles and named collections
    When the CLI writes the bundled ClickHouse's config
    Then the default user has access management, named collection control and may show named collections
    And users and roles created with SQL are stored in a local directory under the ClickHouse data path
    And settings named with the custom_ prefix are accepted, as LWQL tags its profiles and queries with one
