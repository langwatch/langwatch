Feature: A personal project is private to its owner
  Nobody sees inside another person's personal project. LangWatch's operators can turn overseer
  access on for one organisation that asks for it. Its admins are then overseers and can name
  others. An overseer only looks, and looks are recorded. Decision: ADR-272.

  Words used here:
    - "The right": the permission `personalProjects:view`, in a custom role given directly to a
      person, on the whole organisation. It only looks.
    - "Overseer access": one switch per organisation, held by the operators and off until they turn
      it on. "Open", or "opened": it is on, and overseers may look inside. "Closed": it is off, and
      only the owner sees inside. Where the owner is not clear, whoever holds a grant on the project
      or its team counts as the owner, open or closed (PP01b).
    - "Overseer": while open, an admin, someone with the right, or a key one of them made for
      themselves. An overseer changes, creates and deletes nothing inside. Everybody else is
      refused, whatever other grants they hold.
    - "Inside": traces, sessions, prompts, files, charts, evaluations and agents. Spend and request
      counts are billing data and stay visible to whoever may see them.
    - "Admin": holds the Admin role, or `organization:manage` on the organisation, directly or
      through a group.
    - "Her own key": a key whose user is the owner and which the owner made. A person made a key when
      they made every key it came from too, and nobody else has rotated it.

  PPnn numbers one criterion; a letter splits it. A number missing here is not used here.
  Screens: admin-trace-access.feature.

  Background:
    Given an organisation "Acme" with a shared project "Shop"
    And Olive owns a personal project in "Acme" with one trace holding "the heron lands at noon"
    And Adam has the Admin role
    And Gwen is an admin only through a group
    And Dina is a member given `organization:manage` directly
    And Mia is a member with an organisation-wide custom role that can view analytics and traces
    And Vera is a member whose custom role holds the right and nothing else
    And Ada has the Admin role and the right

  Rule: While overseer access is off, only the owner sees inside

    @integration
    Scenario: PP01 Nobody but the owner sees inside a closed personal project
      Given "Acme" is closed
      When Adam, Gwen, Dina, Mia, Vera and Ada each ask Olive's project for its trace list, the trace, a search and an export
      Then every request is refused
      And the refusals of the trace routes carry the reason "personal-project-private", to everyone but Vera, whom no grant would have admitted
      And no answer holds "the heron lands at noon"
      # Evidence: the answers quoted

    @unit
    Scenario: PP01b A project whose owner is not clear opens only by a grant on it
      Given a personal project in "Acme" with no owner on record, and one whose own record and its team's name different owners
      And Otto holds a role on the team of each
      When "Acme" is closed
      Then Otto is let in for what that role carries, and the look is put down to "direct-grant"
      And Adam, Gwen, Dina, Mia, Vera and every key granted the whole organisation, with or without a user, are refused
      When "Acme" is open
      Then Otto is let in as before, and the admins and Vera may look
      And Mia and a key with no user are refused

    @unit
    Scenario: PP01c A grant on someone's personal project lets nobody inside
      Given a member who is no admin, with a grant on Olive's project or on its team
      When "Acme" is closed, or open
      Then they are refused with the reason "personal-project-private"

    @unit
    Scenario: PP01d A scope nothing answers for is never taken as shared
      Given a project and a team that nobody knows
      When someone with an organisation-wide role asks for what is inside, alone or in a batch
      Then they are refused, as in a personal project with no owner

    @unit
    Scenario: PP01e Erasing the owner's account opens a closed project to no admin
      Given "Acme" is closed, and Olive's account is erased, so no record names her
      When Adam, Gwen, Dina, Mia, Vera and keys granted the whole organisation ask for what is inside
      Then each is refused, as before

    @unit
    Scenario: PP01f A bulk read opens a project only by a grant that carries the read
      Given "Acme" is closed, and people and keys with every kind of grant
      When a bulk read asks which personal projects are closed to one of them, naming the permission
      Then it leaves out exactly the projects a check of that permission refuses
      And with none named, someone let in by a grant alone must hold all eleven views
      And while "Acme" is open it leaves out none for an admin, and still every one of other people's for Mia

    @integration
    Scenario Outline: PP02 A key that is not the owner's own is refused
      Given "Acme" is closed
      When <key> asks for the trace, and for a file of Olive's project by its id
      Then both are refused
      And a LangWatchQL query naming her project is refused as a missing project is (query-params.feature, QP09b)
      And a LangWatchQL run with projects "all" leaves her project out
      # Evidence: the four answers quoted for each key

      Examples:
        | key                           |
        | Adam's own key                |
        | an organisation key, no user  |
        | a key Adam made for Olive     |
        | a key Adam made for Ada       |

    @integration
    Scenario: PP03 The owner reads everything, in the app and with her own key
      Given "Acme" is closed
      When Olive asks in the app for the trace list, the trace, a search, an export, a file and a LangWatchQL run
      And she asks with her own key for the trace list, the trace, a file and a LangWatchQL run
      Then each is answered
      # An export is made in the app alone: no key is asked for one.

    @unit
    Scenario Outline: PP03c A key made through another key is the owner's only when both are
      Given "Acme" is closed
      When a key in Olive's name, made through <key>, asks for the trace
      Then it is <answer>
      And the answer is the same while "Acme" is open

      Examples:
        | key                                      | answer  |
        | her own key                              | let in  |
        | a key Adam made for her                  | refused |
        | her own key, made through one Adam made  | refused |
        | a key of nobody's, or of somebody else's | refused |
        | a key that is gone                       | refused |

    @integration @unimplemented
    Scenario: PP03b The owner's scheduled work keeps running
      Given "Acme" is closed, and Olive set up a scheduled evaluation and an alert in her project
      When each falls due
      Then the evaluation writes its result and the alert sends its message
      # Evidence: one evaluation result and one captured message
      # Missing: a live test that brings a schedule forward and catches the message it sends.

    @integration
    Scenario: PP04 An admin acts on a closed personal project from outside
      Given "Acme" is closed
      Then Adam can filter the audit log by her project
      And he can remove Olive from the organisation

    @integration
    Scenario: PP04d An admin changes no setting of a personal project
      Given "Acme" is closed
      When Adam asks to change how long Olive's project keeps data, or its name
      Then each is refused and her project stays as it was

    @integration
    Scenario: PP04b Traces are still sent into a closed personal project
      Given "Acme" is closed
      When an organisation key sends a trace to Olive's project
      Then the trace is stored there

    @integration
    Scenario: PP04c An erasure request still reaches a closed personal project
      Given "Acme" is closed
      When Adam files an erasure request for a user id found in Olive's project
      Then that user's traces there are counted and erased
      And the request shows Adam none of their content
      # Evidence: the answer and the stored rows

  Rule: While closed, nothing else shows what is inside

    @integration @unimplemented
    Scenario: PP06 An aggregate project leaves out other people's closed projects
      Given "Acme" is closed, and an aggregate project covers all personal projects
      When Adam opens its trace list and a chart, and runs LangWatchQL in it
      Then his own personal project is in all three and Olive's is in none
      And the page reads "Personal projects are private in this organization."
      And while "Acme" is open Olive's project is back without editing the aggregate
      # Evidence: the three answers in both states
      # Missing: a seeded aggregate over both personal projects, its chart, and a walk of the page.

    @integration @unimplemented
    Scenario: PP06b A braid out of a closed personal project works only when its owner made it
      Given "Acme" is closed
      And Olive and Adam each made a braid out of her project
      When a trace that both braids reach is opened
      Then the spans of Olive's braid are shown and those of Adam's are not
      And Adam is refused a new braid out of her project
      # Missing: two stored braids that reach one trace, read through the trace door.

    @integration
    Scenario: PP06c An aggregate opens to each reader the personal projects they may see
      Given an aggregate project covers all personal projects, one with no clear owner included
      When "Acme" is open
      Then Adam and Ada read all of them there, and Mia none
      When "Acme" is closed
      Then Adam reads his own alone, and Ada and Mia none
      And a request by a person's key is judged by the key
      And Vera, who holds the right and no view on the aggregate itself, is refused it, open or closed

    @integration
    Scenario: PP06d Once closed, a braid out of a personal project opens only when its owner made it
      Given braids out of Olive's project made by Olive, by Adam, and by nobody on record
      When "Acme" is closed, or open
      Then only the one Olive made opens, whoever reads
      And nobody but Olive may make another, an overseer included

    @unit @integration
    Scenario: PP06e Once closed, a public link opens only when the owner made it
      Given public links to a trace of Olive's made by Olive, by Adam, and by nobody on record
      When "Acme" is closed, or open
      Then only the one Olive made opens, and none where the owner is not clear

  Rule: An overseer looks, and does nothing else

    @unit
    Scenario: PP26 Nobody holds the right by accident
      Given every built-in role at each scope, the Admin seat, the Billing role and a platform operator
      And custom roles that hold every other permission, or `personalProjects:manage`, or everything stored before the right existed
      And the right held through a group, on a team, in an ended, revoked or conditioned grant, or on a Lite or Developer seat
      And keys with every permission, with no user, and bound to a role that holds the right
      When the engine is asked for `personalProjects:view`
      Then it answers no to each of them
      And yes only to a person with a full seat, given a custom role that holds it directly, on the whole organisation

    @unit
    Scenario: PP26b An admin can still make an admin
      Given Adam does not hold the right
      When what the Admin role confers is compared with what he holds
      Then nothing is missing

    @unit
    Scenario: PP26c The right is added without moving any other permission
      When the permissions are listed in order
      Then `personalProjects:view` is the last, and every earlier one keeps its place

    @unit
    Scenario: PP27 The right answers eleven view permissions
      Given "Acme" is open
      When Vera and Ada are asked about in Olive's project
      Then the right gives each the view permission of projects, analytics, cost, traces, annotations, evaluations, datasets, workflows, experiments, prompts and scenarios
      And it gives neither the view permission of secrets, triggers, the assistant, the agent cache or the playground
      And it gives neither a permission to create, change, share or run anything there
      And Vera is refused a shared project she is not in

    @integration @unimplemented
    Scenario: PP27b Someone with the right reads, and is refused every change
      Given "Acme" is open
      When Vera asks Olive's project for the trace list, a trace, a chart, a prompt, a dataset and an evaluation
      Then each is answered
      When Vera creates a share link, edits a prompt, runs the playground, reads secrets and creates an automation there
      Then each is refused
      # Missing: a prompt, a dataset and an evaluation stored in Olive's project. PP14e proves traces and dashboards.

    @unit
    Scenario Outline: PP27c A key uses the right only when its user made it
      Given "Acme" is open
      When <key> asks for the trace
      Then the look is put down to <reason>
      And a look put down to nothing is refused

      Examples:
        | key                                         | reason  |
        | Ada's own key, carrying the view            | right   |
        | a key Ada made through her own key          | right   |
        | Adam's own key, carrying the view           | admin   |
        | Vera's own key, without the view            | nothing |
        | a key Adam made for Ada                     | nothing |
        | Ada's own key, rotated by Adam              | nothing |
        | a key made through one Adam made for Ada    | nothing |
        | a key made through one that is gone         | nothing |
        | a key at the end of too long a chain        | nothing |
        | Ada's own key, with no maker on record      | nothing |
        | a key with no user                          | nothing |

  Rule: An admin gives the right in person, to a person, and it can always be taken away

    @integration
    Scenario: PP28 An admin gives the right to a person, themselves included
      Given "Acme" is opened, and Adam does not hold the right
      When Adam gives Vera the role with the right, swaps her role for it, or saves it with her access
      Then Vera holds the right, and Adam does not
      When Adam gives it to himself
      Then he holds it too

    @unit
    Scenario: PP28b An admin writes a role with the right only in an opened organisation
      Given Adam does not hold the right
      When "Acme" is opened and he creates a role with it
      Then the role is written
      When "Acme" is not opened, or a key or staff signed in as him ask
      Then nothing is written

    @integration
    Scenario: PP28c Nobody gives the right through a key, or while signed in as someone else
      Given "Acme" is opened
      When staff signed in as Adam, an organisation key, or a request that names no giver give the right
      Then each is refused, whether Adam holds the right or not
      And Mia is refused as a member who may not manage the organisation

    @integration
    Scenario: PP28d Nobody gives the right before the organisation is opened, or once closed
      Given "Acme" was never opened, or was opened and is closed again
      When Adam gives the right to Vera or to himself
      Then he is refused as for any permission he does not hold, and nothing is written

    @integration
    Scenario: PP28e The right goes to a person, on the whole organisation
      Given "Acme" is opened
      When Adam gives a role with the right to a group, to a key or on a team
      Then he is refused, and nothing is written
      And for a group or a key he is told that only a person can have it, opened or not

    @unit @integration
    Scenario: PP28f Editing a role never adds or removes the right
      Given a role that is stored, whether somebody holds it or not
      When Adam or a key adds the right to it, or takes the right out of it
      Then it is refused, and the role is unchanged
      But it can be renamed, and its other permissions changed

    @unit
    Scenario: PP28j The import never adds or removes the right on a role it stated before
      Given a stored role, and an old row of it that differs in the right and in other permissions
      When the import states the role again
      Then the role keeps the right, or stays without it, and takes the rest from the old row
      And the import can finish

    @unit
    Scenario: PP28g A key is never saved with the right
      When a key is created or changed with a permission on personal projects
      Then it is refused, naming the permission

    @integration
    Scenario: PP28h An admin without the right still makes a directory token and an "all" key
      Given "Acme" was never opened, or is opened, and Adam does not hold the right
      When Adam makes a directory token, and a key with every permission
      Then he is given both

    @unit
    Scenario: PP28i Someone refused the right is told what to do
      When a role with it is refused because "Acme" is not opened
      Then they read that an admin can request overseer access in Settings, and no permission's name
      And whatever else they lack is still named
      When a role is not deleted because it is in use
      Then they read how many times it is assigned, and to take it away first
      When an edit would add or remove the right
      Then they read that it is set when a role is created, and to create a new role to change it
      And that removing the role from somebody takes the right from them

    @unit @integration
    Scenario: PP29 The right can always be taken away
      Given Vera has a role with the right, and "Acme" is opened or closed again
      When Adam, staff signed in as him, a key or the directory sync removes that role from Vera
      Then Vera may no longer look
      When Adam or an organisation key deletes a role with the right that nobody holds
      Then the role is gone

    @unit
    Scenario: PP29b Once the right is taken away, it stops within 30 seconds
      Given "Acme" is opened, and Vera has just looked inside Olive's project
      When Adam, an organisation key or the directory sync takes the right from her
      Then her next request there, 30 seconds later, is refused

    @unit @integration
    Scenario: PP30 Giving and taking the right each leave a row
      Given "Acme" is opened
      When the right is given to Vera, and taken away by a revoke, a swap, a key or the directory sync
      Then each writes one "personal_project.right_given" or "personal_project.right_taken" row
      And the row names who did it, the key or the sync included, whose right it is, and the role
      And a right someone gives themselves is marked as such
      And the role's id is the one given or taken, and its name is the one when the row is written
      And a written row stays when the role is renamed or deleted, and a redelivery adds no row

    @integration
    Scenario: PP30b A change to a role without the right leaves the rows it always left
      When Adam gives Vera a role without the right, and takes it away
      Then only the grant's own two rows are written

    @unit
    Scenario: PP30e The clocks of two servers hide no row
      Given a role stamped a few milliseconds after the grant that names it, by another server
      When it is given to Vera, taken from her, or swapped for or with a role without the right
      Then that writes its row

    @unit @integration
    Scenario: PP30c The audit log names whose right it was, and every project of a look
      When the audit log lists a right given or taken away
      Then the row names the person, by email where no name is known, or reads "Someone no longer here"
      When it lists one look over three personal projects
      Then the row reads "3 projects", and its details name each of them and nothing of what is inside

    @unit @integration
    Scenario: PP30d Filtering the audit log by a project finds every look that covered it
      Given one look over three personal projects, Olive's among them, and one over two others
      When the audit log is filtered by Olive's project
      Then it lists the first look and not the second
      And no other organisation's look is listed

    @integration
    Scenario: PP31 The role editor offers the right only where it can be given
      Given Adam writes a role
      When "Acme" is not opened, or that cannot be read
      Then the editor does not offer the right, but shows it on a role that already has it
      And a role made without it is never offered it
      When "Acme" is opened
      Then it offers one switch, which says that looks are recorded in the audit log
      And exactly one of "None" and "Read" is marked as chosen, on a role that has it too
      And full access to projects leaves it off

    @integration
    Scenario: PP31b The role editor shows the right as fixed on a stored role
      Given a stored role with the right and other permissions
      When Adam opens it in the editor
      Then the right's line is disabled at "Read", and reads "Set when the role was created."
      When he clears every permission, or changes another one, and saves
      Then the role is saved with the right still in it

  Rule: Only the operators turn overseer access on

    @unit
    Scenario Outline: PP14 Who is let in, by state
      Given "Acme" is <state>
      When each person asks for the trace
      Then <let in> are let in, and everyone else is refused, whatever other grant they hold

      Examples:
        | state  | let in                              |
        | closed | Olive                               |
        | open   | Olive, Adam, Gwen, Dina, Ada, Vera  |

    @unit
    Scenario: PP14d With overseer access on, an overseer is given the views and nothing more
      Given "Acme" is open, and people and keys with every kind of role and grant
      When each asks for any permission in their own, a colleague's and a shared project
      Then in a colleague's project an overseer is given the eleven views of PP27 and nothing else inside
      And everybody else is given nothing inside, whatever their grants
      And the answers in their own and in a shared project are those their grants give

    @integration
    Scenario: PP14e With overseer access on, an overseer reads what is inside and changes nothing
      Given "Acme" is open, and Olive saved a dashboard in her project
      When Adam, or Vera, asks for the trace list, the trace, the dashboard and a LangWatchQL run there
      Then each is answered
      When Adam, or Vera, creates a dashboard there, renames Olive's or deletes it
      Then each is refused, and Olive's dashboard is as she left it

    @unit
    Scenario: PP14b One organisation's switch leaves the others as they are
      Given "Birch" is another organisation, with an admin, someone with the right and a personal project
      When "Acme" is open and "Birch" is closed
      Then Adam and Vera are let in and Mia is refused, and the admin and the one with the right in "Birch" are refused there
      When every organisation is opened, with a rule that keeps "Acme" out of it
      Then Adam is refused, and the admin of "Birch" is let in

    @integration @unimplemented
    Scenario: PP14c An organisation cannot set the switch
      When Adam, Ada, an organisation key, or an AI agent working with approved staff access asks to change it
      Then each change is refused
      And nothing in "Acme"'s settings and no public API route changes the switch
      # Missing: a list of every route that writes a flag, and a staff access session to ask them with.

    @unit
    Scenario Outline: PP16 A switch that cannot be read keeps its last answer
      Given a process that last read "Acme" as <history>
      When the switch can no longer be read
      Then Adam, Ada and Vera are <answer>
      And Olive is let in

      Examples:
        | history     | answer  |
        | open        | let in  |
        | closed      | refused |
        | nothing yet | refused |

    @integration
    Scenario: PP17 The switch takes effect in seconds
      Given "Acme" is open, and Vera and Adam each read Olive's project
      When the operators close it
      Then each one's next new request is refused within 15 seconds
      And Olive still reads
      When they open it again
      Then both are let in within 15 seconds
      # Evidence: timed requests

    @integration
    Scenario: PP17b Overseer access in one organisation leaves the others closed
      Given "Acme" is open, and every other organisation is closed
      When Adam, Gwen and Adam's own key each read the trace
      Then each is let in, and each writes a row whose reason is "admin"
      And Mia and a key with no user are each refused, and write no row
      And in "Birch" the admin is refused with the reason "personal-project-private", and is shown the page of a private project
      And there the admin's own key and a key with no user are each refused with "api_key_permission_denied", which gives no reason
      And nobody writes a row in "Birch"
      When "Acme" is closed again
      Then Adam is refused within 15 seconds, and Olive still reads

    @integration @unimplemented
    Scenario: PP17c A page already open stops being answered
      Given "Acme" is open, and Vera and Adam each have a page of Olive's project open
      When the operators close it
      Then the pages they had open stop being answered within 5 minutes
      # Missing: a live stream held open for minutes; the check that ends it is proven alone, in packages/api.

  Rule: Every look inside is recorded

    @unit @integration
    Scenario Outline: PP18 One look writes one row
      Given "Acme" is open
      When <look>
      Then one "personal_project.view" row is written, naming <named>
      And the same look within 5 minutes writes no second row, whichever process answers it
      # Evidence: the audit rows

      Examples:
        | look                                                                      | named                                    |
        | Adam opens Olive's trace list in the app                                  | Adam, Olive, her project and "admin"     |
        | Ada opens Olive's trace list in the app                                   | Ada, Olive, her project and "right"      |
        | Adam's own key reads the trace                                            | Adam, the key, Olive and her project     |
        | a key with no user reads by a grant on a project whose owner is not clear | the key and no user, and that project    |
        | a LangWatch staff access key reads by such a grant                        | "LangWatch staff", the key and no person |
        | Adam runs a query over many people's personal projects                    | Adam and those projects                  |
        | Adam opens an aggregate project covering Olive's project                  | Adam and the personal projects it read   |

    @unit @integration
    Scenario: PP18b What is not a look writes no row
      Given "Acme" is open
      When Olive reads her own project, somebody is refused in it, a trace is sent to it, and Adam opens a project picker that lists it
      Then no "personal_project.view" row is written
      But reading by a grant on a project whose owner is not clear is a look, for the reason "direct-grant", open or closed

    @integration
    Scenario: PP18c The record never holds what was seen
      Given "Acme" is open
      When Adam searches Olive's project for "the heron lands at noon"
      Then the row says who looked, whose project it was, when, and with which permission
      And it holds neither the search text nor any content

    @integration
    Scenario: PP18d A staff member acting as an admin is named in the record
      Given "Acme" is open
      When a LangWatch staff member acting as Adam reads the trace
      Then the row names Adam and the staff member
      And when they act as Olive herself, the row names Olive, the staff member and "own"

    @unit
    Scenario: PP18e Every way to be allowed records, or says why not
      When the authorization methods that can answer "allowed", and the readers that ask past the route doors, are listed
      Then each records the look or carries a written reason why it does not
      And one missing from the list fails the check, which names it

    @unit @integration
    Scenario: PP18f Another reason, or our staff, is a look of its own
      Given Ada looked inside Olive's project within the last 5 minutes
      When she looks again for another reason, or a LangWatch staff member looks acting as her
      Then each writes a row of its own
      And one read allowed for two reasons writes a row for each

    @integration
    Scenario: PP18g A bulk reader learns which projects it would look inside
      When a bulk reader asks about many projects for one person
      Then it is told other people's personal projects that the person sees inside as an admin, by the right, or by a direct grant where the owner is not clear
      And nothing is recorded until it says it reads them

    @unit
    Scenario: PP18h A question behind the door belongs to the look its door recorded
      Given a route's door recorded who looked inside Olive's project
      When the page asks further in, knowing only the person
      Then the same person and project add no row
      But a project the door did not record does

    @unit @integration
    Scenario: PP18i What an organisation-wide read shows from inside is recorded
      Given "Acme" is open
      When Adam, or his own key, reads the agent registry, the Agents page, the audit log, or the security feed of traces or of the audit log
      Then before the answer is given, one look is recorded into the personal projects it shows from inside
      And it names the member of our staff acting as Adam, when one is
      But nothing is recorded for a project whose details are hidden from the reader, or that the answer shows nothing of
      And a webhook and a pushed security event name no reader, and show nothing from inside

    @unit @integration
    Scenario: PP18j Two processes recording one look at once write one row
      Given "Acme" is open
      When two processes each answer Adam's first look at the same moment, on either side of a window's edge
      Then one row is written

    @unit @integration
    Scenario: PP19 A look that cannot be recorded is refused
      Given the record cannot be written
      When Vera, or Ada's own key, reads the trace by the right, "Acme" being open
      Then each gets a server error and no data
      And while "Acme" is closed, so does somebody with a grant on a project whose owner is not clear
      But an organisation key can still send a trace into Olive's project, and Olive still reads
      When the record can be written again
      Then Vera's next look goes ahead and is recorded

    @unit @integration
    Scenario: PP19b With overseer access on, an admin's look goes ahead without its row
      Given "Acme" is open, and the record cannot be written
      When Adam reads the trace, or an aggregate project covering it
      Then he reads it, no row is written, and our own log holds a warning

  Rule: While closed, being an admin opens nothing

    @integration @unimplemented
    Scenario: PP22 An organisation gets the same answers however it was opened
      Given "Acme" is opened by the switch itself, and then only by its own rule with the switch off
      When Vera repeats the requests of PP27b each way
      Then every answer is the same both ways
      When the rule names an id that is not "Acme"'s
      Then Vera is refused
      # Evidence: the answers compared, and the refused run
      # Missing: the requests of PP27b, which this one repeats.

    @integration
    Scenario: PP23 A member with a wide role is refused, closed or open
      Given "Acme" is closed, or open
      When Mia, and Mia's own key, each ask for the trace list, the trace, a file and a LangWatchQL run inside Olive's project
      Then every request is refused
      # Evidence: the 8 refusals quoted

    @integration
    Scenario: PP24 Everything else a member reads stays the same
      When "Acme" is open, or closed
      Then Mia, and her own key, read "Shop" and her own personal project
      And Adam reads "Shop"

    @integration
    Scenario: PP24b Someone refused in a closed organisation is told the project is private
      Given "Acme" is closed
      When Mia or Adam opens the address of Olive's project
      Then they read "This project is private", and what is inside belongs to its owner
      # Evidence: a screenshot

    @unit
    Scenario: PP24d An admin refused inside a personal project is told what they can do
      Given "Acme" is closed
      When Adam is refused inside Olive's project
      Then the error says that an organization admin can request overseer access in Settings
      And it names no permission to ask for

    # A change can be refused on a view permission. That error keeps the hint, as one about looking.
    @unit
    Scenario: PP24e Someone refused a change in a personal project is told only its owner can
      Given "Acme" is closed, or open
      When Adam is refused a change inside Olive's project
      Then the error says that only its owner can change things there
      And where the permission refused is no view permission, it says nothing of overseer access

    @integration @unimplemented
    Scenario: PP24c A braid shows its spans only when the owner made it
      Given Olive and Adam each made a braid out of her project into "Shop", to a trace of its own
      When Adam and Mia open both traces in "Shop", "Acme" being open or closed
      Then both see the spans of Olive's braid, and neither sees those of Adam's
      # Missing: two stored braids, one by Adam that no door lets him make, read through the trace door.

    @unit
    Scenario Outline: PP25 The engine has one meaning of admin
      Given a person who is <person>
      When the engine decides whether they are let in as an admin
      Then it answers as a check of `organization:manage` does

      Examples:
        | person                                                |
        | in the Admin role                                     |
        | given `organization:manage` directly                  |
        | given `organization:manage` through a group           |
        | given a custom role that holds `organization:manage`  |
        | a plain member                                        |
        | a Lite member in an admin group                       |
        | a Developer in an admin group                         |
        | a disabled admin                                      |

    @integration
    Scenario: PP25b Gaining or losing the way in takes effect within 30 seconds
      Given "Acme" is open, and Mia is refused in Olive's project, whatever her role there can view
      When Adam gives her `organization:manage`, or a role that holds the right
      Then she may look inside within 30 seconds, and still changes nothing
      When he takes it away
      Then she is refused within 30 seconds
