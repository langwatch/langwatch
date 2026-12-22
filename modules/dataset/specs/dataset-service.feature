Feature: Shared Dataset service
  Dataset and Dataset Record behaviour is one process-owned capability.

  @unit
  Scenario: A dataset is created with a portable contract
    Given the process has one Dataset service
    When a caller creates a dataset for a project with columns and records
    Then the service validates the input with the Dataset contract
    And it returns a portable Dataset value
    And the records are written to object storage

  @unit
  Scenario: Dataset names remain unique within a project
    Given a dataset already exists with the slug "golden-set"
    When a caller validates the name "Golden Set"
    Then the result reports the name as unavailable
    And it identifies the conflicting dataset

  @unit
  Scenario: A dataset lookup is tenant-scoped
    When a caller looks up a dataset using another project id
    Then the service throws DatasetNotFoundError
    And it does not return the other project's dataset

  @unit
  Scenario: Records use the Dataset boundary
    When a caller creates, updates, lists, or deletes records
    Then the service checks that the Dataset is ready
    And it delegates persistence to the Dataset record repository
    And it does not expose Prisma records

  @unit
  Scenario: Dataset copy remains a Dataset operation
    When a caller copies a dataset to another project
    Then the service creates the target in object storage
    And it reads the source records through the Dataset record repository
    And it does not construct a Dataset Record feature

  @unit
  Scenario: Compatibility transports share one service
    When the tRPC or REST Dataset transport handles a request
    Then it reads the process-owned Dataset service
    And it does not construct a service or repository per request

  @unit
  Scenario: Upload storage remains an injected Dataset seam
    When an upload is normalized or S3 JSONL chunks are rewritten
    Then the Dataset service uses injected storage and queue capabilities
    And it does not import an object-store client or global Prisma

  @unit
  Scenario: A dataset evaluation finds its dataset by slug alone
    Given a project holding a dataset with the slug "golden-set"
    When a dataset evaluation names "golden-set"
    Then that dataset comes back, archived or not
    And the dataset's id is not read as its slug
    And another project's lookup answers no dataset

  @unit
  Scenario: A dataset evaluation records each scored entry as a batch-evaluation row
    Given a dataset evaluation that scored one entry inside an experiment
    When the row is recorded
    Then the experiment's batch-evaluation records hold it beside the dataset it ran over

  @unit
  Scenario: A dataset created in Postgres is stored under a strict dataset KSUID
    Given a dataset created from the datasets page, a trace's Add to dataset or the API
    When the Postgres store writes the row
    Then its id is a dataset KSUID, as the memory store and an uploaded file's dataset mint

  @integration
  Scenario: The memory and Postgres dataset repositories answer alike
    Given the same datasets and entries written to each backend
    When the same reads, archives, pages and deletes run against every backend
    Then each answers the same rows, the same absences and the same totals
    And neither answers with a dataset belonging to another project

  @integration
  Scenario: Entries written together list in the byte order of their ids
    Given entries written in one batch, so they share a creation time, under ids that differ only in letter case
    When each backend lists them, page by page or after a cursor
    Then every backend lists them in the byte order of their ids, capital letters before lowercase

  @integration
  Scenario: A cursor naming no entry of the dataset answers an empty page
    Given a dataset with entries
    When a backend is asked for the page after an id that is no entry of that dataset, or an entry of another dataset
    Then every backend answers an empty page rather than starting again from the first entry

  @integration
  Scenario: A content migration writes entries in the order the dataset lists them
    Given entries written in one batch under ids that differ only in letter case
    When the content migration reads them page by page into storage
    Then it reads them in the byte order of their ids, the order the dataset lists them

  @unit
  Scenario: A copied dataset lists its entries in the order of its source
    Given a dataset of several hundred entries
    When I copy it
    Then the copy lists its entries in the order the source lists them

  @unit
  Scenario: The dataset transports move without changing who may call them
    Given the dataset and dataset record tRPC surfaces
    When the process mounts them
    Then every procedure keeps the name its callers already use
    And every procedure keeps the access decision it declared before the move

  # Where the declared check reads its scope from is the tRPC runtime's own
  # promise now, stated once at
  # packages/api/specs/transport-declaration-split.feature: "A tRPC check reads
  # the validated input, never the unparsed request". The dataset procedures
  # declare the grant; they no longer wire the check.

  @unit
  Scenario: A copy is refused when the source project is not the caller's
    Given a caller permitted on the target project
    When they copy a dataset out of a project they may not read
    Then the copy is refused
    And nothing is read from the source project

  @unit
  Scenario: A still-preparing dataset refuses record reads and writes
    Given a dataset whose contents are still being prepared
    When a caller reads or writes its records
    Then the transport refuses it as a client precondition failure
    And it does not report a server fault

  @unit
  Scenario: An optional dataset lookup reports an unavailable selection
    Given a dataset lookup that the service says is unavailable
    When the get-by-id transport reads that selection
    Then it answers null
    And it preserves found values and unexpected failures

  @unit
  Scenario: An optional dataset page reports an unavailable selection
    Given a dataset page lookup that the service says is unavailable
    When the paginated-records transport reads that selection
    Then it answers null
    And it preserves found rows, ordering, totals, and unexpected failures

  @unit @regression
  Scenario: A dataset update is pinned to the caller's project
    Given a dataset in the caller's project
    When the caller renames it or changes its columns
    Then the stored update matches the dataset by its id and its project
    And the multitenancy guard lets the update through

  @unit @regression
  Scenario: An import naming a stored object id no store can hold is refused as invalid input
    Given an import request whose storedObjectId contains a NUL character
    When it is validated at the contract
    Then it is refused before any dataset or store is queried

  @unit @regression
  Scenario: A dataset prepared from an uploaded file opens in the browser
    Given a dataset whose rows were prepared from an uploaded file, so its stored size is recorded
    When the browser reads that dataset
    Then the answer carries the size as a plain number the response can hold

  @unit @regression
  Scenario: A dataset stored with upload confirm columns still lists
    Given a dataset whose stored columns still carry the upload's source header, as main stores them
    When the project's datasets are read
    Then the columns read as name and type and the dataset lists, never a 422 for the whole project

  @unit @regression
  Scenario: An import refused before its file is read gives the file's connection back
    Given a dataset import from a stored file
    When the import is refused before the first byte of the file is read
    Then the file's byte stream is ended, so it holds no storage connection
    And the file is opened only once the organization's limits have been read

  @integration
  Scenario: A storage migration pages one project's datasets by id, archived ones included
    Given a project holding a live and an archived dataset, and another project holding one
    When a storage migration reads the project's datasets a page at a time
    Then each page continues after the id the previous page ended on
    And both of the project's datasets appear with their layout, status and chunk count
    And the other project's dataset never appears

  Rule: The Datasets pages are served from the browser application

    # The application keeps everything a browser module may not own: which grant each
    # address is behind, the transport, where a dataset may be replicated to,
    # and the reader's membership.

    @unit
    Scenario: The datasets page is behind the grant its platform page asked for
      Given a reader holds a grant the datasets page does not ask for
      When they open the datasets address
      Then the page does not render
      And the refusal names the grant they are missing
      # datasets:view, carried over one for one from the platform page's
      # permission guard. Widening it here would admit a reader the platform
      # page refused.

    @unit
    Scenario: One dataset's editor opens for anyone who can reach the project
      Given a reader holds no dataset grant at all
      When they open one dataset's address
      Then the editor renders
      # The platform page carried no permission guard: it read a grant only to
      # decide whether to offer the experiment hand-off. Adding one here would
      # break every deep link into a dataset that works today.

    @unit
    Scenario: Replication targets are the teams the reader may create datasets in
      Given the reader belongs to a team whose role does not allow creating datasets
      When the replication picker is offered
      Then that team's projects are not listed
      And a team the reader holds no membership on contributes no projects at all

    @unit
    Scenario: The lite membership role is answered by the application, not inferred
      Given the reader holds the lite membership role
      When the datasets list renders a row's actions
      Then editing and deleting are not offered
      And replicating to another project still is

    @integration
    Scenario: The editor waits for the dataset's status before it reads any records
      Given the dataset read has not settled yet
      When the editor page renders
      Then the record grid is not mounted
      And the reader is told the dataset will appear once it is ready
      # An unsettled status reads as null, and null means "born before the
      # column", so mounting on it would read records from a dataset that may
      # still be processing.

    @integration
    Scenario: A dataset that failed to prepare names the reason and offers a retry
      Given a dataset whose preparation failed
      When the editor page renders
      Then the reader is shown why it failed
      And they are offered a retry
      And the record grid is not mounted

  @unit
  Scenario: A file over the size limit is refused with a clear error
    Given a dataset attachment larger than the upload limit
    When its size is checked
    Then it is refused as dataset_attachment_too_large
    And the refusal names the largest size accepted

  @unit
  Scenario: A dataset upsert names its dataset outright
    Given a dataset upsert that names an experiment and no dataset name
    When the input is validated
    Then it is refused before the application is asked

  @unit
  Scenario: An empty dataset stored in chunks reads as empty
    Given a ready dataset stored in chunks that holds no chunks, as an earlier release creates it
    When its records are read, listed or copied
    Then it reads as an empty dataset
    And only a dataset with no chunk count recorded is refused as drift

  @unit
  Scenario: Records added to a dataset stored in chunks answer with the ids they were stored under
    Given a new dataset, stored in chunks
    When records are added without ids
    Then each record returned carries the id it was stored under
    And those ids update and delete the stored records

  Rule: A redelivered write that skips existing ids adds each row once

    @unit
    Scenario: A retried add that skips existing ids keeps one copy of each row in the record table
      Given a dataset in the record table that already holds rows "rec-a" and "rec-b"
      When rows "rec-a", "rec-b" and "rec-c" are added again with skipExistingIds
      Then the dataset holds each row once, "rec-a" and "rec-b" as first stored

    @unit
    Scenario: A retried add that skips existing ids keeps one copy of each row in chunks
      Given a dataset stored in chunks that already holds rows "rec-a" and "rec-b"
      When rows "rec-a", "rec-b" and "rec-c" are added again with skipExistingIds
      Then the dataset holds each row once, "rec-a" and "rec-b" as first stored

    @unit
    Scenario: A retried add that skips existing ids keeps one copy of each row in a single legacy file
      Given a dataset kept as one legacy file that already holds rows "rec-a" and "rec-b"
      When rows "rec-a", "rec-b" and "rec-c" are added again with skipExistingIds
      Then the dataset holds each row once, "rec-a" and "rec-b" as first stored

    @unit
    Scenario: A skipped id another dataset holds stores no row of the write
      Given row "rec-a" belongs to another dataset in the record table
      When rows "rec-a" and "rec-n" are added with skipExistingIds
      Then the write is refused with dataset_record_id_taken and "rec-n" is not stored

    @unit
    Scenario: A retried add that skips existing ids answers the rows as stored
      Given a dataset that holds rows "rec-a" and "rec-b", in each storage layout
      When "rec-a", "rec-b" and "rec-c" are added again with skipExistingIds and new content
      Then the answer gives "rec-a" and "rec-b" with their first stored content, and "rec-c" as written

    @unit
    Scenario: A chunked dataset rereads every chunk when an older chunk changed before the lock
      Given a dataset stored in chunks whose older chunk was rewritten after the scan before the lock
      When a retried id held only in that rewritten chunk is confirmed under the lock
      Then the confirm finds it

    @unit
    Scenario: A chunked dataset rereads every chunk when a chunk could not be read before the lock
      Given a dataset stored in chunks whose chunk read fails during the scan before the lock
      When a retried id is added again with skipExistingIds
      Then the scan gives way and the confirm under the lock still finds the held id

    @unit
    Scenario: A chunked dataset finds a retried row after other rows were appended
      Given a dataset stored in chunks that holds "rec-a" and gained rows after it
      When "rec-a" is added again with skipExistingIds, once the scan before the lock is out of date
      Then the dataset still holds one "rec-a"

    @integration
    Scenario: A retried add that skips existing ids raises no unique violation in Postgres
      Given a dataset in the record table that holds row "rec-a"
      When rows "rec-a" and "rec-b" are written again with skipExistingIds
      Then the write succeeds and both rows read back once
      And without skipExistingIds the same write fails on the unique id

    @integration
    Scenario: A skipped id another dataset holds refuses the write
      Given row "rec-a" belongs to another dataset
      When rows "rec-a" and "rec-b" are written with skipExistingIds
      Then the write fails with code dataset_record_id_taken
      And "rec-b" is not written either
