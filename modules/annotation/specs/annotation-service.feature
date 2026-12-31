Feature: Annotation service boundary

  @integration
  Scenario: reusable annotation browser surfaces stay in the feature web package
    Given a trace surface renders an annotation card or editor
    When the application composes its queries, mutations and trace navigation
    Then the card, editor body, diff and score controls come from annotation-web
    And the application supplies only narrow data and action ports

  @integration
  Scenario: a process composes one annotation capability
    Given the process selects annotation's Postgres or memory repository factory at startup
    When an annotation caller requests a write or projection read
    Then it uses the same callable AnnotationApi instance
    And it does not construct a repository for the request

  @unit
  Scenario: annotation input is validated by the contract
    Given an annotation command has an incomplete anchor
    When the service receives the command
    Then validation fails before persistence is called

  @unit
  Scenario: a required annotation lookup throws
    Given the requested annotation does not exist in the project
    When the service performs the ordinary lookup
    Then it throws AnnotationNotFoundError

  @unit
  Scenario: a missing project retains its original handled error
    Given ProjectApi throws ProjectNotFoundError for the requested project
    When the annotation app configures a queue in that project
    Then the same error reaches the caller unchanged
    And no queue is created

  @unit
  Scenario: a trace marker failure does not fail a committed annotation mutation
    Given trace marker creation and removal are unavailable
    When a reviewer creates and then deletes an annotation
    Then both annotation mutations succeed
    And the annotation is absent after deletion
    And the marker failures are logged

  @unit
  Scenario: annotation persistence stays private
    Given a PostgreSQL row is returned
    When the annotation repository maps the row
    Then the result conforms to the contract schema
    And generated Prisma types do not cross the package boundary

  @unit
  Scenario: queue references use their owning services
    Given a queue command names project members and score definitions
    When the annotation app validates the command
    Then project ownership comes from ProjectApi
    And members are read in one OrganizationApi batch
    And invalid project or member references retain the existing 404 or 400 outcome

  @unit
  Scenario: queue-item writes are atomic
    Given a queue command has traces, queues and users
    When the queue-item service upserts its queue items
    Then all upserts use one database transaction
    And requeueing keeps the existing unique-key and done-state behaviour

  @unit
  Scenario: queues and queue items are stored under strict KSUIDs
    Given a queue is created and traces are queued into it
    When Postgres stores the queue and its items
    Then the queue id is a fresh annotationqueue KSUID and each item id a fresh annotationqueueitem KSUID
    And no id is left to a database default, as the memory store already does

  @integration
  Scenario: trace projections receive anchored annotations
    Given a project has comments about a trace and about fields within it
    When the service reads annotations for a trace projection
    Then it returns both comments with their anchor fields

  @integration
  Scenario: queue transport orchestration remains one annotation seam
    Given a compatibility route manages queues or score definitions
    When this extraction is used
    Then the annotation app owns queue configuration and read orchestration
    And score definitions and queue-item writes use their respective private services
    And it does not create a separate queue or score feature package

  @unit
  Scenario: transport user projections preserve their legacy shape
    Given an annotation result set names users
    When a tRPC transport returns it
    Then the annotation app loads those users once through UserApi
    And project and queue reads retain full user scalars
    And trace reads retain only id, name and image

  Rule: Every role uses the same annotation app and queue workflow

    @unit
    Scenario: Queue configuration validates references before reserved names
      Given a queue configuration contains a member outside the project organisation
      And its name resolves to a reserved queue slug
      When the queue service configures the queue
      Then the invalid member is rejected before any queue lookup or write

    @unit
    Scenario: A queue's slug is its slugified name, as the legacy product wrote it
      Given a queue configuration is named "Café & Réview_Team"
      When the queue service configures the queue
      Then the queue's slug is "cafe-and-review-team"

    @unit
    Scenario: Completing an item derives the organisation from its project
      Given a reviewer names a queue item in a project
      When the queue service marks the item done
      Then it resolves the organisation from that project
      And the repository receives that project, organisation and reviewer
      And an unreachable item produces the annotation queue item not-found error

    @unit
    Scenario: Queueing keeps only distinct traces held by the project
      Given the requested trace IDs contain duplicates, blanks and unresolved traces
      When the queue service queues them for validated annotators
      Then only distinct trimmed trace IDs held by that project are written
      And all other supplied IDs count as skipped

  @integration
  Scenario: the score settings screen asks for scores only once a project resolves
    Given the annotation-scores screen renders before its project has resolved
    When the screen mounts and the score editor opens or closes
    Then no score list is requested with an empty project id
    And the list is requested once the project resolves

  @unit
  Scenario: The annotation trace step records every organization's annotations a page at a time
    Given three organizations, each with an annotated trace
    When the annotation trace upgrade step runs
    Then every annotation is recorded on its trace
    And the step saves its checkpoint after each page, naming the page's last organization

  @unit
  Scenario: The annotation trace step resumes after the last page of organizations it saved
    Given the annotation trace upgrade step's checkpoint names the second organization
    When the step runs again
    Then only the third organization's annotations are recorded

  @unit
  Scenario: A dry run of the annotation trace step records nothing and saves no checkpoint
    Given three organizations, each with an annotated trace
    When the annotation trace upgrade step runs as a dry run
    Then no annotation is recorded and no checkpoint is saved
    And the report counts the annotations it would record

  @unit
  Scenario: The annotation trace step stops between projects when the worker stops it
    Given an annotation trace upgrade step whose run has been aborted
    When the step runs
    Then no annotation is recorded and no checkpoint is saved

  @integration
  Scenario: The annotation trace step is a background step that waits for old writers to go
    When the worker's installed modules list their upgrade steps
    Then annotation:record-trace-annotations is a background data step
    And it runs only once no older image serves

  @integration
  Scenario: An edited annotation score's typed name is the one saved
    Given the score form opened on an existing score and the score loaded
    When its name is edited and saved
    Then the save carries the typed name and the loaded description

  @unit
  Scenario: An annotation is saved without a suggestion over a value hidden from its author
    Given a trace whose stored corrected input or output is hidden from a reviewer
    When the reviewer saves an annotation that suggests another text for it, or clears its suggestion
    Then the rest of the annotation is saved, and it keeps the suggestion it had, if any
    And the stored correction is unchanged
    And the answer names the field and says why, without the hidden value

  @unit
  Scenario: An annotation says when its suggestion met a newer correction
    Given someone else keeps changing the correction while a reviewer saves a suggestion
    When the save answers
    Then the rest of the annotation is saved without the suggestion
    And the answer says the correction was changed by someone else

  @unit
  Scenario: A suggestion from someone who may only create annotations is checked too
    Given a reviewer who may create annotations but not update them, with content hidden from them
    When they save an annotation whose suggested text holds a placeholder
    Then the rest of the annotation is saved without the suggestion, and the answer says why
    And the same text from such a reviewer who sees all content is saved as typed

  @unit
  Scenario: A saved suggestion or a plain comment carries no notice
    Given a reviewer saves a plain comment, or a suggestion that is stored
    When the save answers
    Then the answer carries no notice

  @integration
  Scenario: The annotations REST routes never change a trace correction
    Given an annotation carrying a suggested output
    When an API caller updates it, or adds another, and also sends a suggested output
    Then the comment and rating are saved
    And the suggestion and the trace correction are unchanged

  @integration
  Scenario: The page says when an annotation was saved without its suggestion
    Given the server saved an annotation but left its suggestion out
    When the save finishes
    Then the page confirms the annotation was saved and shows why the suggestion was not
    And a suggestion that was saved shows only the confirmation

  @integration
  Scenario: A suggestion that was not saved stays in the form
    Given the server saved an annotation but left its suggestion out
    When the save finishes
    Then the form stays open with the text the reviewer typed
    And saving again updates that annotation instead of adding another
    And a reviewer who may only create annotations can copy the text but not save again
    And a form closed and opened again starts a new annotation

  @integration
  Scenario: A late answer leaves a form opened since alone
    Given a reviewer saved an annotation and opened another form before the answer
    When the server answers the first save
    Then the page shows the answer, and the open form keeps its text
    And saving that form adds a new annotation and leaves the first one alone

  @integration
  Scenario: Text typed for one trace is not carried to the next
    Given a reviewer typed a suggestion on a trace and has not saved it
    When the open form moves to another trace
    Then the form starts from that trace's own output, and saving stores that
    And the same trace being read again keeps the typed text

  @integration
  Scenario: A first suggestion says when it can't be changed later
    Given a reviewer who can't see the input or output they suggest a text for
    When they write a first suggestion
    Then one line under the field says it can't be changed after saving
    And a reviewer who can see it reads no such line
