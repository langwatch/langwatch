Feature: Keeping one organization's ClickHouse data on a managed ClickHouse service

  An organization's own ClickHouse may be run by a managed service while the shared server stays
  self-run. A managed service takes no server configuration: it chooses the Keeper paths and the
  cluster name, it accepts only custom settings that start with SQL_, it holds users in its own
  replicated store, and it refuses remote(), system.user_directories and system.zookeeper.

  CLICKHOUSE_SERVER_KIND__<label>__<orgId>=managed declares it, beside the organization's route.
  One process talks to both servers, so every difference is decided per server from this variable
  and never from a setting of the whole process. No variable means a self-run server, which is
  treated exactly as it was.

  How rows move to and from a managed server is in clickhouse-organization-copy.feature.

  Background:
    Given a shared self-run ClickHouse configured via CLICKHOUSE_URL
    And the organization "org_1" routed to a server of its own under the label "acme"

  # ---------------------------------------------------------------------------
  # The declaration
  # ---------------------------------------------------------------------------

  @unit
  Scenario: An organization's server is self-run unless declared managed
    Given CLICKHOUSE_SERVER_KIND__acme__org_1 is "managed"
    When the server kinds are read
    Then the server of "org_1" is managed
    And the server of every organization without the variable is self-run

  @unit
  Scenario: A server kind that cannot be read is refused, never guessed
    Given CLICKHOUSE_SERVER_KIND__acme__org_1 has another value, or two variables name "org_1"
    When the kind of the server of "org_1" is asked for
    Then it is refused by name of the variables and without their values
    And other organizations' kinds are still read

  @unit
  Scenario: The stores refuse a route whose server kind cannot be read
    Given a live route for "org_1" whose server kind has another value
    When the stores read their routes
    Then the route of "org_1" is refused by the name of the kind variable, never served as self-run
    And the error is logged with that name and without its value
    And other organizations' routes are served

  @unit
  Scenario: A kind for an organization with no route is reported
    Given a kind variable names an organization that no live, staged or retired route names
    When the migrate task resolves its endpoints
    Then it warns with the name of that variable

  # ---------------------------------------------------------------------------
  # Migrations
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Each server is migrated with its own cluster and database engine
    Given CLICKHOUSE_CLUSTER and cold storage are set for the shared server
    When the migrate task or the upgrade runner migrates every live server
    Then the shared server keeps that cluster, that Keeper path and cold storage
    And the managed server is migrated on its own cluster, with no database engine named and no cold storage
    And a managed server whose database is not Replicated is refused without a word about CLICKHOUSE_CLUSTER

  @unit
  Scenario: Migrations stop when a server's kind cannot be read
    Given the server kind of "org_1" is unreadable
    When the migrate task resolves its endpoints
    Then it fails naming the variable, before any server is migrated

  # Dropping expired rows rewrites whole parts, and the next backup stores them again. Self-run
  # servers take the interval from their configuration, which a managed service does not let us write.
  @integration
  Scenario: A managed server rewrites parts for expired rows once a day at most
    Given a managed server with a table that has a TTL and one that has none
    When its TTLs are reconciled twice
    Then the table with a TTL waits 86400 seconds between two merges that only drop expired rows
    And the table without one keeps the server's own setting
    And the second run changes nothing

  # A move away from the server repeats the deletes and updates since the switch. ClickHouse forgets
  # the older ones after 100 on a table, a managed service after 10, and that table is then copied
  # in full.
  @integration
  Scenario: A managed server remembers a thousand deletes and updates of each table
    Given a managed server with a table that has a TTL and one that has none
    When its TTLs are reconciled
    Then each table keeps 1000 ended deletes and updates

  @integration
  Scenario: A self-run server keeps its own interval for expired rows
    Given a self-run server with a table that has a TTL
    When its TTLs are reconciled
    Then no table names an interval of its own

  # ---------------------------------------------------------------------------
  # Who signs in: tasks as the server's administrator, the app as a user of its own.
  # CLICKHOUSE_ADMIN_URL__<label>__<orgId> is set for the tasks alone. Without it, tasks sign in
  # with the organization's route, as on every other server.
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Tasks sign in to a managed server as its administrator
    Given CLICKHOUSE_ADMIN_URL__acme__org_1 names the server of "org_1" with another user
    When the migrate task, the upgrade and the organization copy resolve that server
    Then each signs in as the administrator
    And the app's user is made after the migrations of that server and on no other server

  @unit
  Scenario: Without an administrator every task signs in with the route
    Given no administrator is set
    When the tasks resolve every server
    Then each is reached with its own route and no user is made

  @unit
  Scenario: An administrator that does not fit the route is refused
    Given an administrator for a self-run server, for another server or database, or with the app's own user
    And one whose URL is not https, and one beside an app user whose name needs quotes in a statement
    When the tasks resolve that server
    Then they stop with the name of the variable and without its value
    And no server is touched

  # Holding that server alone would leave its organization served over an old schema.
  @integration
  Scenario: The upgrade stops when a managed server's administrator is not set
    Given the route of a managed server names the app's own user and no administrator is set
    When the migrate task or the upgrade runs
    Then it stops with the name of the administrator's variable, whether or not that user exists yet
    And no server is migrated
    And a route that names the administrator itself is migrated as before

  @unit
  Scenario: A managed server that is slow to answer does not hide its missing administrator
    Given a managed server with no administrator set, which answers after six seconds
    When the upgrade runs alone
    Then it waits for the answer, and stops with the name of the administrator's variable
    And a worker does not wait that long, and goes on with the other servers

  @integration
  Scenario: The upgrade fails when it cannot migrate a server only it can reach
    Given the upgrade has the administrator of a managed server that does not answer
    When it runs
    Then every other server is migrated, and the upgrade then fails with that server's name
    And the run is recorded as failed
    And an upgrade without the administrator holds the server back as before

  @unit
  Scenario: A server only the upgrade can reach has the full wait
    Given two private servers that do not answer yet, one with an administrator set
    When the upgrade runs
    Then it waits for that one as long as for the shared server
    And it waits for the other one for five seconds, because a worker catches it up later

  @unit
  Scenario: A managed server that accepts a connection and never answers does not stop a worker
    Given a managed server that accepts connections and answers none
    When a worker asks which servers it is the administrator of
    Then it goes on within 10 seconds
    And that server is left to the migration, which waits for it

  @unit
  Scenario: A worker catches the other servers up without a managed server's administrator
    Given a worker without the administrator of a managed server
    When the worker runs the upgrade to catch another private server up
    Then it leaves the managed server alone if that server has every migration of this release
    And it stops with the administrator's variable if the managed server is behind

  @unit
  Scenario: A managed server a worker only reads is recorded as current
    Given a worker without the administrator of a managed server that has every migration
    When the worker runs the upgrade
    Then the server's history is read and recorded, so no later run finds it behind
    And nothing is changed on that server

  @unit
  Scenario: Two organizations cannot share one user of a managed server
    Given an administrator for a managed server that a second organization's route names too
    And both routes sign in as the same user, with another database or password
    And, on another port, the shared server's own URL signs in as that user
    When the tasks resolve that server
    Then they stop with the names of both routes, before any server is touched
    And a user for each organization is accepted

  @unit
  Scenario: Organizations that share one user of a managed server get it made once
    Given two organizations whose routes are one URL, each with the administrator set
    And a third one with a user of its own on that server
    When the upgrade runs
    Then it makes the shared user once and the third organization's user once

  @integration
  Scenario: The app's user of a managed server reads and writes rows and nothing more
    Given the upgrade made the app's user on a managed server
    When the app inserts, updates, deletes and reads rows
    Then each is accepted, and a view fed by the insert is filled
    And it reads the system tables the app uses
    And a change of the schema, of a user or of a right is refused
    And so is a read of another database, and an export to another server

  @integration
  Scenario: The app's user is left alone when it is right
    Given the app's user has its rights and its password
    When the upgrade runs again
    Then no statement is sent

  @integration
  Scenario: The app's user is brought back to its rights
    Given the app's user was given more, may give its rights on, or lost some
    When the upgrade runs again
    Then it has exactly its own rights
    And no read of a system table is refused meanwhile, because one statement replaces them all

  # The upgrade cannot tell which password the running app uses, so it takes none away.
  @integration
  Scenario: A new password does not stop the running app
    Given the route names a new password for the app's user, and the running app has the old one
    When the upgrade runs
    Then both passwords sign in, and no read of the running app is refused
    And no later upgrade takes one of them away, also when the route names the old one again
    And while more than one signs in, each upgrade says so in the log, with the user's name and
      the statement that keeps the route's password alone

  @integration
  Scenario: The roles of a move stay with the app's user
    Given a move of the organization runs, and its writes go through a role of that move
    When the upgrade runs again
    Then the app's user still has that role and nothing was changed

  @integration
  Scenario: The app writes while its user is corrected
    Given the app's user holds its write rights itself and has no role
    When the upgrade runs while the app inserts
    Then no insert is refused, because the role is given before the user's own rights are taken

  @integration
  Scenario: The app reads while its user is corrected
    Given the app's user reads its rows and a system table by a role of its own, or by its write role
    When the upgrade runs while the app reads, and inserts wait in the server's buffer
    Then no read is refused, because the user has each read itself before a role is taken
    And no insert is refused, because the user stops signing in with that role before it is taken

  # A server lets an administrator neither give nor take a right that administrator lacks, and
  # refuses a whole statement for one such right.
  @integration
  Scenario: A right the administrator lacks does not stop the correction of the others
    Given another administrator let the app's user read a system table, or every table
    And the administrator of the upgrade may neither give nor take that read
    When the upgrade corrects the user
    Then each other right it should not have is taken, and no read is refused meanwhile
    And a read that is more than its own stays and is named in the log, also one of every system table
    And a right to write that cannot be taken stops the upgrade before any read is taken

  @integration
  Scenario: A system table the administrator may not give does not stop the upgrade
    Given an administrator without the right to give a read of a system table
    When the upgrade makes the app's user
    Then the app reads and writes its rows
    And the tables it cannot read are named in the log

  # The rights to write are on one role, so taking them from it stops every write at once.
  @integration
  Scenario: The app's user can write only through its one role
    Given the app's user on a managed server
    When the write rights are taken from its role
    Then its next insert, update and delete are refused and it still reads

  # ---------------------------------------------------------------------------
  # Threads: a managed plan refuses a statement or profile that names more than it allows
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A statement asks a private server for no more threads than it allows
    Given the server of "org_1" allows 2 threads
    When statements that name 4 threads are routed to it
    Then they are sent with 2, and the server's cap was read once
    And a statement that names 1 thread is sent with 1

  @unit
  Scenario: A smaller plan is learned from the first refusal
    Given the server of "org_1" allowed 4 threads when its cap was read
    When its plan is made smaller and it refuses a statement for its threads (Code 452)
    Then the next statement reads the cap again and is sent with the new one

  # On one replica insert_quorum = 'auto' waits until it times out (Code 319).
  @unit
  Scenario: An insert waits for no quorum on a server of one replica
    Given an insert that asks for insert_quorum = 'auto'
    When it is routed to an organization's own server
    Then it is sent without a quorum where the tables have one replica
    And with it where they have more, or the server does not say, and on the shared server

  @unit
  Scenario: A cancelled statement does not wait for the thread cap
    Given the server of "org_1" has not answered its thread cap yet
    When a statement that waits for it is cancelled
    Then it is refused at once and never sent
    And a statement that still waits is sent when the cap arrives

  @unit
  Scenario: The shared server is sent the threads a statement names
    Given a statement that names 4 threads
    When it is routed to the shared server
    Then it is sent with 4 and no cap is read there

  @unit
  Scenario: The reader's profile stays within a managed server's thread cap
    Given a managed server that allows 2 threads
    When LangWatchQL is provisioned there and on a self-run server
    Then the managed server's profile allows 2 threads
    And the self-run server's profile keeps the shipped number, with no cap read

  # ---------------------------------------------------------------------------
  # Statements at once: a managed plan refuses the next one instead of queueing it (Code 202)
  # ---------------------------------------------------------------------------

  @unit @integration
  Scenario: A process sends a managed server no more statements than its share of the limit
    Given the managed server of "org_1" says how many statements it runs at once
    When more statements than that are sent at once
    Then the process sends 70% of the limit divided by CLICKHOUSE_CLIENT_REPLICAS, and queues the rest
    And it sends at least two, one read and one insert, and never more than the deployment configured
    And the limit was read once
    And the lowest of the limits on the user, on all users and on the whole server counts

  # The service picks the node of each connection, so this bounds the average node. One that is full
  # by chance refuses with Code 202, which is retried: specs/analytics/clickhouse-concurrency-resilience.feature
  @unit @integration
  Scenario: A managed server of several nodes is sent the share of all of them
    Given the name of the managed server resolves to one address per node
    When the process reads the limit
    Then its share is 70% of the limit times the addresses, divided by CLICKHOUSE_CLIENT_REPLICAS
    And a name that cannot be looked up counts as one node

  @unit @integration
  Scenario: A limit on one kind of statement bounds only that kind
    Given a managed server with a limit on all statements and a lower one on reads
    When more reads than that are sent at once
    Then the process sends its share of the limit on reads
    And its inserts are held to the limit on all statements only

  @integration
  Scenario: Organizations on one managed server share one bound
    Given "org_1" and "org_2" are routed to the same managed server
    When both send more statements than the process's share at once
    Then together they send the share, and the limit is read once
    And when the login of "org_1" may not read the limit, the next try reads it as "org_2"

  @integration
  Scenario: A managed server whose limit cannot be read is sent few statements at once
    Given the managed server of "org_1" does not answer its limit
    When statements are sent
    Then each is answered, one read and one insert at a time
    And a warning names the organization
    And the limit is read again later, and the bound goes up once it is answered

  @integration
  Scenario: A self-run private server keeps the configured bound
    Given the server of "org_1" is self-run
    When statements are sent
    Then as many as the deployment configured run at once and no limit is read

  # ---------------------------------------------------------------------------
  # Answers: a managed service may quote 64-bit integers, so a count arrives as text
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A managed server answers the app with numbers, as the shared server does
    Given the server of "org_1" is managed and the server of "org_2" is self-run
    When the ClickHouse clients of the process are built
    Then the client of "org_1" asks for 64-bit integers unquoted
    And the clients of "org_2" and of the shared server name no such setting

  # Our own image pins these in its profile. A managed service takes no profile of ours, so every
  # statement names them. The service must know both: ClickHouse 26.3.11 or newer, and 26.4.3 or newer
  # on the 26.4 line.
  @integration
  Scenario: A managed server too old for the settings is refused before it is migrated
    Given a managed server that does not know one of those settings
    When the upgrade migrates it
    Then it stops with the name of the setting and the version to upgrade to
    And nothing was created on that server

  @unit @integration
  Scenario: A managed server counts equal inserts as the shared server does
    Given a managed server that drops an insert equal to an earlier one by default
    When two traces add the same values to one bucket of a rollup
    Then the rollup counts both
    And the clients of a self-run server and of the shared server name no such setting

  @unit @integration
  Scenario: A read of one week on a managed server skips the other weeks
    Given a managed server whose FINAL reads every partition by default
    When a FINAL read is limited to one week
    Then it reads only the partition of that week
    And the LangWatchQL reader's profile holds the same setting

  # ClickHouse compiles a filter after a few runs, and 26.3 then fails some queries that passed before.
  @unit @integration
  Scenario: A managed server never compiles the filter of a query
    Given the server of "org_1" is managed and the server of "org_2" is self-run
    When the ClickHouse clients of the process are built
    Then the client of "org_1" turns the compiling of expressions off
    And the clients of "org_2" and of the shared server name no such setting
    And the LangWatchQL reader's profile on the managed server holds the same setting

  @integration
  Scenario: The upgrade keeps a settings profile the operator gave the reader
    Given an operator gave the LangWatchQL reader of a managed server a settings profile
    When the upgrade sets up LangWatchQL there again
    Then the reader still has that profile
    And the settings of its own profile are as before

  @integration
  Scenario: A LangWatchQL count on a managed server is a number
    Given a managed server whose own profile quotes 64-bit integers
    When the reader counts rows
    Then the count is a number

  # ---------------------------------------------------------------------------
  # LangWatchQL
  # ---------------------------------------------------------------------------

  @unit
  Scenario: The tenant setting is named per server
    Given the shared server's tenant setting starts with custom_
    When LangWatchQL is provisioned on a managed server and a query is routed to it
    Then the row policies there and the query both name SQL_api_key_hash
    And a self-run server's policies and queries keep the shared setting's name

  @unit
  Scenario: A query to a server whose kind cannot be read is refused
    Given the server kind of "org_1" is unreadable
    When a member of "org_1" runs a LangWatchQL query
    Then the query is refused before it reaches any server

  @unit
  Scenario: A managed server's access model is written through SQL whatever the shared mode is
    Given the shared server's access model is rendered into users.d files
    When the private targets are planned
    Then the managed server's plan writes its access model through SQL
    And a self-run private server's plan keeps the shared mode

  # The self-run guard reads system.user_directories and stays as it is on every self-run server.
  @unit
  Scenario: A managed server proves that users replicate by creating one
    Given a managed server refuses system.user_directories
    When LangWatchQL provisioning guards it
    Then a throwaway user that no host may sign in as is created and seen on every replica, then dropped
    And provisioning is refused when a replica does not show the user, or when more replicas exist than its cluster reaches
    And the throwaway user is dropped after a refusal too

  @unit
  Scenario: App functions replicate where a throwaway function reaches every replica
    Given a managed server refuses system.zookeeper
    When provisioning decides whether app functions are safe there
    Then a throwaway function is created, looked for on every replica and dropped
    And app functions are left out when a replica does not show it, or when the server refuses it

  @integration
  Scenario: The proof leaves nothing behind on a real server
    Given a ClickHouse server whose users are created through SQL
    When the managed guard proves users and functions on it
    Then both proofs pass and no throwaway user or function remains

  # The tenant setting is the reader's only free setting, so its value decides what it may read.
  @integration
  Scenario: A reader on a managed server sees only the organization its key hash names
    Given a reader provisioned with SQL_api_key_hash and rows of two organizations on the server
    When it reads with the first organization's key hash
    Then it sees only the first organization's rows
    And with no key hash, an empty one or an unknown one it sees no row
    And no statement or setting without the other organization's key hash shows it that organization's rows

  # A managed service lets a user with no grant read system.query_log, where a statement keeps its
  # key hash. The validator refuses system tables first; this is the server's own refusal.
  @unit
  Scenario: The reader on a managed server is given no row of other users' statements
    When LangWatchQL is provisioned on a managed server and on a self-run server
    Then the managed server's reader has a policy that shows it no row of each system table holding other users' work
    And of each older copy of one that an upgrade renamed, as query_log_0
    And no policy the server gives every user can show those rows again
    And those policies are written before the reader is granted any table
    And the self-run server's reader gets none

  @integration
  Scenario: A managed reader finds no statement of another user in the query log
    Given a managed reader that may select from system.query_log
    When it counts the rows of system.query_log
    Then it sees none
    And another user still sees the log

  @integration
  Scenario: A managed reader finds no other project's id in the text of a delete
    Given a delete that names another project on a table the managed reader may read
    When the reader counts the rows of system.mutations
    Then it sees none
    And another user still sees the delete

  @unit
  Scenario: A row policy on a managed server carries the name of its reader
    When LangWatchQL is provisioned on a managed server and on a self-run server
    Then each row policy of the managed server's reader has the reader in its name
    And the self-run server's row policies are named after their table alone

  @integration
  Scenario: Setting up a second reader leaves the first one's policies as they are
    Given a database on a managed server with the row policies of one reader
    When LangWatchQL is provisioned there for another organization
    Then the first reader's policies are the same as before
    And each reader is given the rows its own key hash names

  @integration
  Scenario: A row policy with the former name goes once the new one is there
    Given a managed server's reader has row policies named after their table alone
    When LangWatchQL is provisioned there again
    Then the reader has the policies that carry its name and none of the former ones
    And a policy with the former name that applies to another user too stays

  @unit
  Scenario: A former row policy stays until every replica has the new one
    Given a managed server of three replicas where two show the reader's new policy
    When the former policy is to be dropped
    Then it goes once the third replica shows the new one
    And it stays when that replica never does

  @integration
  Scenario: The set-up stops when the database has another reader
    Given a database on a managed server that another organization's reader may read
    When LangWatchQL is provisioned there
    Then it stops before it writes anything and names that reader

  @unit
  Scenario: The upgrade says which reader to drop
    Given the set-up on a managed server stopped because of another reader
    When the upgrade reports it
    Then the warning names the organization, the database and the other reader

  # LangWatch's PostgreSQL datasets on a managed server: tables that read PostgreSQL as one login
  # of its own, with a view there of its own organizations' rows alone. A managed service mounts no
  # file with that login, so the upgrade writes it: LWQL_PRIVATE_POSTGRES_URL__<label>__<id>, which
  # only the upgrade and the tasks are given.
  @unit
  Scenario: A managed server's PostgreSQL login is read from its own variable
    Given a PostgreSQL login set for "org_1" and for the placement "placement_free1"
    When the upgrade reads the logins
    Then each has its host, its port or 5432, its database, its user and its password

  @unit
  Scenario: A PostgreSQL login that cannot be read is refused by the name of its variable
    Given a PostgreSQL login that is no PostgreSQL URL, lacks a part, carries parameters or is set twice
    When the upgrade plans that managed server
    Then nothing runs on the server
    And the warning names the variable and no part of its value

  @unit
  Scenario: A PostgreSQL login is never sent to a ClickHouse unencrypted
    Given a managed server that the upgrade reaches over http, on another machine
    When the upgrade plans it with a PostgreSQL login
    Then nothing runs on the server and the warning names the variable
    And without a login the server is planned as before

  @unit
  Scenario: A PostgreSQL login that nothing uses is reported by name
    Given a PostgreSQL login for a self-run server, for a pushed key map, for no route or for no organization
    When the upgrade plans the private servers
    Then it names each variable and changes nothing

  @unit
  Scenario: The move of one organization reports no other organization's variables
    Given a PostgreSQL login and a key map for an organization on the move and for another one
    When the staged server of the one on the move is provisioned
    Then only its own variables are read, and none of the other's is reported as unused

  @unit
  Scenario: A managed server without a PostgreSQL login is refused before anything is written
    Given a managed server whose key map comes from PostgreSQL, with no login set for it
    When LangWatchQL is provisioned there and the server holds no login either
    Then no statement is written to it and the warning names the variable to set
    And a server that holds a working login already is provisioned with it

  @unit
  Scenario: A PostgreSQL login is tried on every replica before it replaces the one in use
    Given a PostgreSQL login that PostgreSQL refuses
    When LangWatchQL is provisioned on the managed server
    Then the login the server holds is not changed and no table is written

  @integration
  Scenario: Every replica of a managed server is asked for the role of its PostgreSQL login
    Given a managed server of several replicas and a login that is a direct member of its role
    When the upgrade asks the server for the login's role, with the login's name and without it
    Then each replica answers that it is a direct member
    And no replica does for a login that has the role through another role only

  # Without the variable the upgrade does not know the login's name, and still tells the two apart.
  @integration
  Scenario: A held PostgreSQL login that is no direct member of its server's role is refused
    Given a managed server that holds a login with its role through another role only
    When LangWatchQL is provisioned there without a PostgreSQL login
    Then that server is refused, and it is accepted again once the login is a direct member

  # A login reads no row, and no error, unless it is a direct member of lwql_org_<md5 of the
  # organization id>, or for a placement of lwql_placement_<md5 of the placement's whole id>.
  @unit @integration
  Scenario: A PostgreSQL login without the role of its server is refused
    Given a managed server that answers through a PostgreSQL login
    When LangWatchQL is provisioned with another login that works and is no member of the role
    Then it stops, and the warning names the variable and the role
    And the login the server holds is not changed and its queries still answer

  @unit
  Scenario: A PostgreSQL login that is busy for a moment is tried again
    Given a PostgreSQL login that is refused because its connections are in use
    When LangWatchQL is provisioned on the managed server
    Then the login is tried again for up to 20 seconds and the tables are written
    And a login refused for another reason is tried once

  @unit
  Scenario: A PostgreSQL login that the server does not take is never reported as set
    Given a managed server whose own configuration defines the collection of the login
    When LangWatchQL is provisioned there with another PostgreSQL login
    Then it stops and names the variable, although the login the server holds still works

  @unit
  Scenario: The PostgreSQL tables wait until every replica reads through the login
    Given a managed server of three replicas where one takes the new login late
    When LangWatchQL is provisioned there
    Then the tables are written once a read through the login works on every replica
    And a replica that still reads through the login it held before does not count
    And they are not written when it never does

  @integration
  Scenario: A managed server reads the PostgreSQL datasets as its own login
    Given a managed server and a PostgreSQL login of its own
    When LangWatchQL is provisioned there with a PostgreSQL login
    Then a reader sees the rows of the project its key hash names in a PostgreSQL dataset
    And a second run changes nothing it sees

  @integration
  Scenario: Every PostgreSQL dataset takes a new password
    Given a managed server provisioned with a PostgreSQL login
    When the login gets a new password and LangWatchQL is provisioned with it
    Then every PostgreSQL dataset answers again

  @integration
  Scenario: Only the administrator may use a managed server's PostgreSQL login
    Given a managed server provisioned with a PostgreSQL login
    When the reader or the app's user reads PostgreSQL through that login directly
    Then the server refuses it
    And neither is shown the login's password

  @integration
  Scenario: A managed server's PostgreSQL password is in no log of its own
    When LangWatchQL is provisioned with a PostgreSQL login
    Then the password is in no statement the server logged

  @integration
  Scenario: A managed server changes from pushed key rows to the PostgreSQL datasets
    Given a managed server whose key map holds pushed rows
    When LangWatchQL is provisioned there with a PostgreSQL login
    Then the key map reads PostgreSQL and the reader's rows are those its key hash names
    And provisioned with a pushed key map again, it holds rows of its own once more

  # A run needs one connection for the key map in mode "postgres", whatever it reads. A local copy of
  # the key rows leaves the connections to the runs that read a PostgreSQL dataset.
  @integration
  Scenario: A run over ClickHouse rows needs no PostgreSQL connection with a local key map
    Given a managed server with a local key map and a login that PostgreSQL no longer accepts
    When a member runs a query over ClickHouse rows
    Then it is answered, and a query over a PostgreSQL dataset is refused

  @integration
  Scenario: The upgrade fills a local key map before a query can depend on it
    Given a managed server whose key map comes from PostgreSQL
    When LangWatchQL is provisioned there with a local key map
    Then the local key map holds one row for each project of the server, before a policy reads it
    And the reader had its right to read it before that
    And the reader sees no key row but its own in either key map

  # The upgrade changes the server first, and the processes get the new value one after another.
  @integration
  Scenario: Processes of both modes run while a managed server changes its mode
    Given a managed server that the upgrade changed to a local key map, or back from it
    When a process that still has the former mode checks the server and runs a query
    Then the check passes and the query is answered with the project's rows

  @integration
  Scenario: Every upgrade removes the key rows of projects that are gone
    Given a local key map with a row of an archived project and one of an organization that left
    When LangWatchQL is provisioned there again
    Then both rows are gone, and every other project still reads its rows
    And an upgrade that cannot read PostgreSQL removes nothing

  @integration
  Scenario: A local key map changes back to the PostgreSQL one
    Given a managed server with a local key map
    When LangWatchQL is provisioned there with the key map from PostgreSQL
    Then each member reads its own rows alone, and a row left in the local key map gives nothing

  # PostgreSQL serves the app from the same allowance, so the login of a managed server gets a low
  # CONNECTION LIMIT. PostgreSQL refuses a connection past it at once, and the query waits its turn.
  @integration
  Scenario: A query past the login's connection limit waits for a free connection
    Given a PostgreSQL login that has every one of its connections in use
    When a member runs a query over a PostgreSQL dataset and a connection is free a second later
    Then the query is answered

  @integration
  Scenario: A query is refused when no connection comes free
    Given a PostgreSQL login that has every one of its connections in use
    When a member runs a query over a PostgreSQL dataset
    Then it is refused within seconds with "lwql_busy", which asks to try again
    And it changes no other login's connections

  @unit
  Scenario: Only a refusal for the connection limit is sent again
    Given PostgreSQL refuses a connection for the login's limit, or for any other reason
    When a member runs a query
    Then the refusal for the limit is sent again, a bounded number of times and seconds
    And any other failure is reported after one attempt

  # ---------------------------------------------------------------------------
  # Operations
  # ---------------------------------------------------------------------------

  # Rendered config has no restrictive form, so writing one there as a plain policy would hide less.
  @unit
  Scenario: Only SQL can hold a policy that narrows every other one
    Given an identity whose policy is joined with AND to the server's other policies
    When its access model is written as SQL and as a config file
    Then the SQL says so and the config file is refused

  # ADR-272's app reader needs ClickHouse 26.8 and is proven on self-run servers only. While the
  # shared server has a reader, an organization on a managed server is refused its reads.
  @unit
  Scenario: The app reader is not provisioned on a managed server
    Given the shared server has an app reader and an organization is on a managed server
    When the upgrade provisions the app reader
    Then the managed server is left out and named, whether or not its reader route is set
    And every other server gets its reader

  @unit
  Scenario: A managed server without a backup log leaves the shared server's backup state alone
    Given the managed server has no system.backup_log and the shared server has one
    When storage statistics are collected twice
    Then the shared server's backups are not reported as recovered
    And the managed server's missing log is reported once
