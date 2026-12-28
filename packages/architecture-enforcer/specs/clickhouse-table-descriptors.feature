Feature: ClickHouse table descriptors in the table-ownership policy
  The typed builder (ADR-272) names a table through a descriptor,
  `defineClickHouseTable({ name: "..." })`, instead of a string literal. The
  clickhouse-table-ownership policy resolves a descriptor to its table, so a
  ported repository keeps its owner, its writes and its reads. A module that
  reads a table through another module's descriptor, or its own copy of one,
  is a reader of it, admitted only by that table's share declaration; declaring
  a descriptor alone is not access.

  Background:
    Given the policy reads the table list from the goose migrations

  @unit @architecture
  Scenario: A module inserting through its descriptor's table name owns the table
    Given trace declares a descriptor of trace_summaries
    When trace's repository inserts with the descriptor's $table.name as the table
    Then trace owns trace_summaries
    And no finding names trace_summaries

  @unit @architecture
  Scenario: A constant set from a descriptor's table name is that table
    Given trace's repository binds a constant to the descriptor's $table.name
    When it inserts with that constant as the table, and substitutes it into SQL
    Then trace owns trace_summaries

  @unit @architecture
  Scenario: A database-qualified insert through a descriptor's table name is a write
    Given trace declares a descriptor of trace_summaries
    When trace's repository inserts into `${database}.${descriptor.$table.name}`
    Then trace writes trace_summaries
    And the same insert through a name nothing binds records no write

  @unit @architecture
  Scenario: A builder read from a foreign descriptor is a foreign read
    Given trace writes trace_summaries
    And analytics declares its own descriptor of trace_summaries
    When analytics' repository reads from that descriptor with the builder
    Then the policy reports that analytics reads trace_summaries, owned by trace
    And a space before the builder call's bracket changes nothing

  @unit @architecture
  Scenario: A builder join on a foreign descriptor is a foreign read
    Given trace writes trace_summaries
    When analytics' repository joins an imported descriptor of trace_summaries
    Then the policy reports that analytics reads trace_summaries, owned by trace

  @unit @architecture
  Scenario: A builder full join on a foreign descriptor is a foreign read
    Given trace writes trace_summaries
    When analytics' repository full-joins an imported descriptor of trace_summaries
    Then the policy reports that analytics reads trace_summaries, owned by trace

  @unit @architecture
  Scenario: A read handed a descriptor's table name is a read
    Given trace writes trace_summaries
    When analytics hands a read the descriptor's $table.name as its table
    Then the policy reports that analytics reads trace_summaries, owned by trace

  @unit @architecture
  Scenario: A descriptor reached through a re-export is still the table
    Given trace's descriptor is re-exported by a barrel
    When trace's repository inserts with the imported descriptor's $table.name
    Then trace owns trace_summaries

  @unit @architecture
  Scenario: A foreign descriptor read on the share list passes
    Given trace shares trace_summaries for reading with analytics
    When analytics reads from its descriptor of trace_summaries with the builder
    Then no finding names analytics

  @unit @architecture
  Scenario: Declaring a descriptor is not access
    Given analytics declares a descriptor of trace_summaries and never uses it
    When the policy runs
    Then trace_summaries has no reader in analytics

  @unit @architecture
  Scenario: A local alias of a foreign descriptor is a foreign read
    Given trace writes trace_summaries
    When analytics' repository binds its descriptor of trace_summaries to a local alias and reads from the alias
    Then the policy reports that analytics reads trace_summaries, owned by trace
    And the read passes once trace shares trace_summaries with analytics

  @unit @architecture
  Scenario: A shadowed descriptor name resolves to its nearest binding
    Given analytics binds a foreign descriptor, inside a block, to a local name that shadows its own descriptor
    When analytics reads and inserts through that name inside the block and outside it
    Then the accesses inside the block are of trace_summaries
    And the accesses outside it are of analytics' own table

  @unit @architecture
  Scenario: A name a parameter, catch or local function declares hides an outer descriptor
    Given analytics imports trace's descriptor as summaries
    When a destructured parameter, a catch variable or a local function also named summaries is read from with the builder
    Then none of those reads is counted as a read of trace_summaries

  @unit @architecture
  Scenario: A constant aliasing an imported descriptor's table name in another file is that table
    Given one file binds a constant to an imported descriptor's $table.name and exports it
    When analytics' repository imports that constant and reads from it in SQL
    Then the policy counts a read of trace_summaries

  @unit @architecture
  Scenario: Table-name aliases that import each other in a cycle resolve to nothing
    Given two barrels each re-export the same table-name constant from the other
    When analytics' repository reads from one of them in SQL
    Then the policy finishes and counts no read

  @unit @architecture
  Scenario: A function-local constant set from a foreign descriptor's table name is a foreign read
    Given analytics' repository binds a constant inside a function to its descriptor of trace_summaries' $table.name
    When it reads from that constant in SQL
    Then the policy counts a read of trace_summaries

  @unit @architecture
  Scenario: A parameter hides a file constant set from a descriptor's table name
    Given analytics' repository holds a file-level constant set from its descriptor of trace_summaries' $table.name
    When a function whose parameter has the same name reads from that parameter in SQL or hands it to a read helper
    Then those reads are not counted as reads of trace_summaries
    And a read from the file-level constant itself still is

  @unit @architecture
  Scenario: A long chain of local aliases still reaches the descriptor
    Given analytics binds its descriptor of trace_summaries through twelve local aliases
    When it reads from the last alias with the builder
    Then the policy counts a read of trace_summaries
    And aliases that refer to each other in a loop resolve to nothing
