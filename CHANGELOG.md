# Changelog

## Unreleased

### Projects and setup

- The Tasks tab can show a board: a column per stage with the number of
  tasks, the longest wait and the tasks that wait longest
- Projects with pictures have a gallery of their tasks, with the boxes of
  the result drawn in and the bulk actions of the table
- The stage of a task (open, in progress, in review, sent back,
  adjudication, complete) is a filter and a column of the task table
- Batches can be for certain teams, people with a tag, or people by name.
  Teams are on a new page, tags on the Members tab
- The batch page, the batch list and needs attention name batches the people
  they are for cannot finish, with the reason
- The import page and `POST /api/v1/projects/:id/batches` (`team`, `tag`)
  take who a batch is for
- People see the names of their own teams on their account page
- Every change to a project's instructions is kept as a version, with who,
  when and a line on what changed; any two can be compared on the overview
- A manager can ask annotators to confirm a change. They get no new task
  before they have; tasks they hold and work that was sent back go on. The
  members page shows who has confirmed
- The notice about changed instructions leads to a page that shows what is
  new next to the full text
- Every submission keeps the version of the instructions it was made under.
  Reviewers see when that is an older one, the export can carry it, and the
  quality page has a table by version
- Project templates: save the setup of a project and start the next one from
  it. A gallery on the new project page fills the form, and nothing is
  created before it is saved
- Ten templates come with the app, each with instructions, review settings
  and example tasks
- Templates can be downloaded and imported as a JSON file, which never holds
  rates, people, dates or budgets. A file with an unknown or wrong setting
  is refused with all of its problems listed
- Saving, importing, renaming, removing and downloading a template are in
  the audit trail
- A visual builder for the task page of a project, with a preview that can
  be tried out, undo and redo, and the JSON as a second tab
- The settings and the new project page show the schema as controls first;
  the text box is on the JSON tab
- A project has a default layout for its labeling page and can fix it for
  everyone (Settings, Labeling page). Both are in the audit trail and are
  copied with the project
- A table of all tasks in a project with filters, columns to choose, saved
  views, and moving, exporting and using as gold for many tasks at once
- Batches of equal priority are handed out in the order they were imported,
  by time and no longer by their lowest task number
- A Progress tab per project: answers per day, what is left by stage, how
  long work waits for review, the median time per task, and a range of dates
  for the end from the last two weeks, or the reason why there is none
- Managers also see there what the project cost so far, the same amount as
  on the pay report, and an estimate of the total
- An optional due date and budget in the project settings. Admins and
  project managers get one notification when the forecast passes either
- Background jobs can run once a day by themselves
- The demo data has a project in the middle of its run
- The project tabs wrap on a desktop, and on a phone the row scrolls to the
  open one
- Schema edits are checked against stored work. The settings form refuses
  another kind or field name once tasks exist, removing or renaming a label,
  entity type or box label that answers use, turning off `multiple` or
  `allowTie` while answers depend on them, and a new rubric dimension that
  scored answers lack. It shows what an edit would do while typing, and the
  error says where the answers are stored and points to "Duplicate project"
  for a redesign
- A saved schema edit is recorded in the activity log with the schema before
  and after, and the activity tab says what changed
- Pairwise consensus averages only the dimensions of the current rubric,
  over the answers that have a score for them
- Mail through your own SMTP server (`SMTP_URL`, `MAIL_FROM`, `PUBLIC_URL`):
  invitations with a link that sets the password, links for a forgotten
  password, and notifications at once or once a day, chosen per kind on the
  account page. Off without a server
- People shows how each invitation stands, can send it again, and sets the
  hour of the daily mail
- The names on People no longer run under the role list on a phone
- An installation can keep the pictures of its tasks itself, in a folder or in
  an S3-compatible bucket. The import page then takes a zip or single
  pictures, and rows name them instead of giving an address
- Only people who may see a task get its picture, at an address that works for
  minutes and for them alone
- Deleting a batch deletes its pictures once no other task uses them
- A role for clients: they see the projects they are added to, with progress,
  finished tasks and results, and nothing about gold tasks, times or pay
- Clients accept a batch or send it back with a comment; reviewers keep or
  correct the results, and nobody's pay changes
- To clients, people are "Annotator 1" and "Reviewer 1" on every page and in
  every file
- When a result changes in an accepted batch, the client and the managers are
  told
- Managers choose what clients may download, and open audits and comment
  threads to them
- Search and a command menu on every page: Ctrl+K (Cmd+K on a Mac) or the
  button in the header finds pages, projects, batches, templates, people, a
  task by number, id or external id and a submission by its reference
- "Next task", "Start reviewing" and launching, pausing or reactivating a
  project can be done from the menu
- The header fits every width: notifications are a bell on narrower screens,
  and the links fold into the menu below 1024 px
- The task builder edits questions about the boxes or entities of a label.
  What stored answers use cannot be removed or given another type
- The built-in template for street scenes asks about its boxes
- Tasks can be moved to a new batch from the task table
- The task builder takes a tree of labels as indented lines or from a CSV
- A built-in template and a demo project "Product categories", with labels
  in a tree

### Importing and labeling

- A language model can suggest answers for a batch (Settings, off by
  default). Before a run a manager sees the number of tasks, the tokens and
  the price, and sets a limit at which it stops. It can be stopped and
  continued
- What the model suggests has to be a valid answer; what is not is counted
  with its reason. Projects with pictures cannot use it, since pictures are
  not sent
- A batch is paused while a model runs over it
- A new labeling kind for rating conversations: ratings, tags and a better
  answer for each turn of the assistant, the turn where it went wrong, and
  ratings for the whole
- Comments can point at a turn of a conversation
- The batch search and the task table find a conversation by what is said in
  it
- The quality page says what kappa is about, or why a project has none
- The demo data has a project with assistant conversations
- Custom forms: a new kind of project whose page is put together from texts,
  pictures and questions, with questions that wait for an earlier answer.
  Works with review, consensus, gold tasks, kappa on one main question,
  import and export (`input_<id>` columns in CSV)
- Editing a custom form that has work is checked question by question: what
  stored answers use cannot be removed
- The quality page says which question the kappa of a form is about
- The demo has a "Support reply check" project with a custom form
- Checks before a submission. A manager sets rules under Settings, without
  JSON: working time, length of a text, words that must not be used,
  repeated text, the same text as in the last answers, a label that needs
  something else, the number of entities or boxes. A block refuses the work
  and says why; a warning asks once and can be handed in anyway. Revised
  work is checked too, and gold tasks like any other. The review page shows
  the warnings an answer was handed in over, and the quality page counts how
  often each check fired and was ignored
- Layouts for the work and revise pages, under "View": standard, focus (only
  the task; `e` shows the instructions), split (source left, answer right,
  each scrolling on its own) and wide (instructions under the task), with
  three text sizes and three steps of spacing. The choice is kept per person
  and labeling kind. Switching keeps the answer, its undo history and the
  zoom of a picture
- The revise page shows the instructions, and says when they changed since
  the work was handed in
- The score table of a comparison fits a phone, the entity cursor scrolls
  into view in long texts, and areas that scroll can be reached with Tab
- Comments on tasks: ask about a task, a field, an entity or a box from the
  work page, and keep the task or let it go. Reviewers and managers answer
  there and on the review and task pages, `@name` tells someone, and threads
  are resolved and reopened. Annotators only see threads on their own work
- A Comments tab per project with the open threads, and "Your questions" for
  annotators
- Notifications for mentions, replies and comments on one's work, without
  the text
- Managers can remove a comment; its text is deleted and the audit trail
  says so
- Undo and redo for entity spans, as for boxes: Ctrl+Z, Ctrl+Shift+Z (or
  Ctrl+Y, now in both) and two buttons. Marking, removing and changing a span's type are steps, taking
  the suggestion is one too, and each undo says what came back or went. It
  replaces putting back only the last removed span
- "Take back the last task" on the work page for two minutes after a
  submission. The work becomes work to revise on "My work", as if it had
  been sent back but marked as taken back. Only while nothing has read it:
  waiting for review and not reserved, or accepted without review on a task
  that is not complete. Handed in again, it goes where it went the first
  time, with the same review draw; the time already credited and the rate
  stay. Gold tasks are not taken back where the project shows gold feedback
- A daily task limit per project (Settings, Queue). One person may hand in
  that many tasks in the project per UTC day, and a claim they still hold
  counts too; skips do not. A claim past the limit is refused with a message
  that says when the next day starts, and the dashboard offers no work there.
  The count is taken under a lock on the person, so two tabs claiming at once
  cannot both pass it
- Managers can release someone's claim from "Claims" on the task page. The
  confirmation says how long the claim ran and whether a draft is lost. The
  task goes back to the queue and the release is in the audit trail
- Suggested answers. A `_prediction` column in an import file, or a project
  rule set under Settings (keyword lists per label for text classification,
  phrase lists per entity type for spans), suggests an answer for each task.
  The rule runs after the import, with a time limit, only over tasks nobody
  has been handed. The batch page says how far it got, can continue a run
  that stopped and can run a changed rule again from scratch. Annotators see the suggestion in a
  dashed box and take it with "Start from the suggestion"; nothing is filled
  in or handed in by itself. Suggestions are checked against the schema,
  stored apart from answers and count nowhere: not in consensus, agreement,
  gold scores or pay. The quality page shows how often each annotator handed
  one in unchanged and how the rule scores against the gold answers, the
  review page says whether the answer is a suggestion, and the JSON Lines
  export carries the suggestion and how each annotation used it. Gold tasks
  only show the rule's suggestions: a `_prediction` on a gold row is refused,
  and the quality page warns when file predictions alone make gold tasks
  stand out

- A fifth labeling kind, image classification (`image_classification`, with
  `imageField`, `labels` and `multiple`): the image, then the same label
  buttons and keys as text classification. Answers, consensus, gold scoring,
  agreement (kappa on the quality page) and export are those of text
  classification. Image addresses follow the rule of box projects, and the
  server never fetches them. The demo has a fifth project, _Street scene
  check_
- An image that does not load, on an image classification or a box task,
  says so with its address and points to Skip ("Content is broken or
  unreadable") instead of showing a broken picture. While it has failed the
  labels, the keys and the submit button are off, so Skip is the only way on;
  revised work cannot be handed in again, and a reviewer can send it back but
  not approve or fix it

- Drafts: the work page saves the answer in progress and the working time to
  the server a moment after each change and when the tab is hidden or closed,
  and a reload continues from there. Revising sent-back work keeps a draft the
  same way; the qualification test keeps its answers in the browser tab. What
  is kept in the tab belongs to one user and is removed on sign-out
- Import reads tab-separated files, semicolon CSV files and JSON arrays next
  to CSV and JSON Lines, and takes a quote inside a field as text
- A file is imported completely or not at all. The option to skip invalid
  rows is gone; the refusal lists the first 20 problems and counts the rest
- An upload is cut off at 5 MB instead of being read first, and zip and gzip
  files are refused without being unpacked
- Image addresses for box projects have to be http or https URLs or a path on
  the portal; `//host` addresses are refused now. The server never fetches
  them. Addresses inside a network (loopback, private, link-local and
  reserved IP addresses, names without a dot or under `.local`) are refused
  too, unless the installation lists the host in `INTERNAL_IMAGE_HOSTS`
- An import is refused when a quoted field is never closed (naming the line
  where it opened), or when a row nests more than 32 levels deep or holds more
  than 10,000 values. A bad gold answer in a re-imported CSV export is
  reported on its own row
- A gold answer for a comparison may only be a tie where the schema allows
  ties, and a batch is refused when the schema changed while its file was
  read
- Shortcuts for every action, all from one key map: a key for every label (1
  to 9, 0 for the tenth, then letters, shown on the buttons), pairwise rubrics
  that can be typed (digits walk the score rows, the arrows choose inside a
  row), `s` for the skip form, and on the review page `s` for the feedback
  box, `e` for "Fix it myself" and Esc to cancel a fix. Ctrl+Enter hands in
  the task, or the skip while the skip form is open
- Approving by key takes two keys, `a` and then Enter, and any other key
  calls it off. Right after a decision the keys that decide wait a moment, so
  a held or repeated key cannot approve the next submission unseen
- Entity spans are selected with a click, get another type with a key and are
  removed with Delete or the × next to them. The last removal can be undone
- `?` lists the shortcuts of the page and the project's labeling kind, on the
  work, review, revise and qualification pages
- Shortcuts keep working while a radio button has focus, and work on keyboard
  layouts where the digits need Shift and on the number pad. On the
  qualification test they act on one question, the one that was clicked or
  holds the focus, and that question is marked
- Queue order: a batch has a priority and can be paused from its page
  (higher numbers are handed out first; a paused batch hands out nothing new,
  claims on it can be finished, and resuming continues where it was). A
  project can hand out tasks in import order or shuffled, in an order of each
  annotator's own that stays the same for them. "Gold spacing" makes each task
  an annotator gets gold with a chance of 1 in N, per annotator, never as the
  first task of a session, keyed with a secret per project so the timing
  cannot be worked out. The dashboard count leaves paused batches out.
  With the default settings the order is the same as before
- Boxes can be moved by dragging and resized from eight handles, and with the
  keyboard: Tab walks through the boxes, the arrows move the one that has
  focus (Shift for ten pixels), `r` makes them resize it, `n` puts a new box
  in the middle of the view. `r` is no longer a label key, so labels 24 to 30
  moved one letter on (`t` to `z` instead of `r` to `y`)
- Zoom and pan for box images: the wheel, `+`, `-` and `f`, buttons, and
  Space with a drag. Reviewers and managers get the same zoomable picture
  without the editing. Zoom is kept for the session and is never part of an
  answer
- Undo and redo for boxes (Ctrl+Z, Ctrl+Shift+Z and buttons): drawing,
  moving, resizing, relabelling and removing
- Entity spans can be marked from the keyboard: Tab to the text, the arrows
  go word by word, Shift with an arrow selects more, Enter marks
- Classification labels, the pairwise preference and the review score are
  real radio groups: one tab stop, the arrows choose
- The list under a box image says each box's label, place and size; a box
  picked there gets focus on the image, and its label can be changed there
- After "Submit and next" focus goes to the next task and a screen reader
  hears that it loaded; after any other navigation focus goes to the page
  content. Changes to spans and boxes, the time left and a failed draft save
  are said aloud
- The list of shortcuts holds focus while it is open and gives it back when
  it closes; so do the skip form and the armed approval
- More time can be asked for up to three times per claim instead of once,
  each time in the last two minutes; the server refuses it earlier. A first
  submission is still credited at most two time limits
- On hourly projects the "I need more time" button says that the extra time
  is time to finish and that time beyond two time limits is not paid, and the
  earnings page says the same
- Hints, key caps and meta text are darker (`text-slate-500`, 4.5:1 or more)
- Tests: a `dom` test project (jsdom, Testing Library, `vitest-axe`) checks
  the interfaces and the main pages with axe, and a unit test works out the
  contrast of every text colour from the stylesheet
- An import notices rows that are in the project already, or in the file more
  than once, and asks whether to leave them out, take them in or stop. Case,
  spaces and columns the task does not show do not count
- `POST /api/v1/projects/:id/batches` takes `duplicates` (`import`, `skip` or
  `stop`) and answers with how many there were. Without it they are taken in,
  as before
- The batch page and the audit trail say how many rows were left out
- Two imports into one project at the same moment no longer give their tasks
  the same positions
- Boxes and entities can have attributes: yes/no, one of several or a short
  text. They are asked beside the object, by pointer or keyboard, right
  after drawing when one is required
- Changing the label of an object keeps the values the new label also has,
  and undo brings back the others
- `_gold` and `_prediction` take `attributes`
- COCO, Pascal VOC, JSON Lines and CSV exports carry attributes; the export
  page says that YOLO and CoNLL leave them out
- Labels in a tree for text and image classification, up to 2,000 on 8
  levels, with a search and number keys on the labeling page
- Move finished work over from Label Studio, COCO, YOLO, CoNLL or a data set
  from Hugging Face. The page makes the project's schema from the file and
  shows what comes over, and what does not, before anything is created
- Labels from another tool count as results and are in every export, and
  count for nobody's pay, speed or scores. They can also come in as
  suggestions or as gold, or go past a reviewer first
- A taxonomy of Label Studio becomes a project with a tree of labels, or
  goes into one

### Review and quality

- Reviewers can pick what was wrong from a list when they send work back,
  fix it or find something in a spot check, with keys (`w`, then the
  numbers)
- Each project has its own list of categories (Settings, What was wrong) and
  can require one. Renaming keeps the counts, removing hides a category and
  keeps old records readable. Changes are in the audit trail
- Annotators see the categories with the feedback, and what reviewers found
  in the last 90 days on "My work"
- The quality page counts categories by annotator and by week; its CSV has a
  new last column, `what_was_wrong`
- Quality audits use the project's list and keep the one they were made with
- Projects can have up to three review stages, each with its own people,
  share and way of sending work back
- The review page, the queue and the Review tab show and count the stages
- Changing the stages shows what happens to unfinished work before it is
  saved
- A share of the tasks (10% by default) gets no suggestion from the model on
  purpose, and the quality page compares agreement, gold accuracy, time and
  corrections of the two groups
- A gold task made from a consensus takes over the model's suggestion of its
  original, and is not made where it would stand out
- Language model check, off by default: a manager's rules in plain words are
  held against each submission or a share of them, and reviewers see a
  verdict and a reason per rule. It never approves, sends back or changes
  pay; at most it lists work accepted unseen for a spot check. Needs
  `ANTHROPIC_API_KEY` on the server and a switch per project, and sends the
  task and the answer to the Claude API. With a daily limit, token totals
  and "Try it" on reviewed work
- A review page made for reviewing: the answer, what is known about it
  beside it (earlier rounds, time spent, how the annotator's other work
  went, the instructions), and a decision bar that stays in sight. Revised
  work opens with what changed since it was sent back, listed in words and
  marked in the text or on the image. It can also be compared with the
  suggestion or with another accepted answer, which stays closed until the
  reviewer opens it. `c` goes to the comparison
- The review queue is a strip on the review page and can be filtered by
  annotator, batch and why the work was picked. The filters stay on while
  reviewing
- Every review keeps the answer it was about. Rounds from before this
  version show their answer only where it was still known
- Quality audits, on the Audits tab: a manager draws a random sample of
  accepted work by batch, annotator, reviewer or date, and people who had no
  hand in it record what is right and wrong, with a category, a severity and
  a note. The result is an error rate with its 95% range, by annotator,
  reviewer and category, with a CSV. An audit changes nothing about the
  work, its pay, consensus or gold scores
- An audit view of one item: the answer as it stood, everything that
  happened to it, and the findings beside it, with shortcuts for all of it
- Making and closing an audit, asking a reviewer and downloading the results
  are in the audit trail
- Notifications inside the app, with an unread count in the header and a
  `/notifications` page: work sent back or corrected, a dispute opened (to
  admins and managers) and settled (to the annotator and the reviewer), a
  gold score changed by a rescore (only where gold feedback is on), a claim
  released by a manager and changed instructions. Each is written with the
  event it is about. Read ones go after 90 days. No mail is sent
- Spot checks. On the annotator page and the task page, reviewers and
  managers can spot check accepted work that no reviewer has seen: a QA
  score, a verdict (fine, or would have sent it back) and feedback the
  annotator sees on "My work". Nothing about the work changes, not its
  status, pay, task or consensus, and it cannot be disputed. The quality
  page and its CSV show spot checks in a column of their own, out of the
  approval rate, the reviewed share and the QA score
- A reviewer can let go of a submission they reserved, and managers can
  release another reviewer's reservation from the review queue, with an
  entry in the audit trail
- Review sampling: a project can review a share of its submissions instead of
  all of them. The draw happens once at submission and is stored; each
  annotator's first ten submissions and all work of annotators flagged for low
  gold accuracy are always reviewed; work that is not drawn is accepted at
  once and can complete its task
- Reviewer reservations: "Start reviewing" reserves the oldest free submission
  for one reviewer for 15 minutes, the queue shows who holds what, and a
  decision on a submission someone else holds is refused. Two reviewers asking
  or deciding at the same moment can no longer end up on the same submission.
  The review page renews the hold while the reviewer works, so a long fix is
  not lost to the next reviewer
- Quality page and its CSV: share of each annotator's work that was reviewed
- Disputes: an annotator can contest a send-back or a correction, once per
  decision and within a time limit set on the project. Anyone who can review,
  except the reviewer who decided, upholds or overturns it with a note. An
  overturned decision no longer counts in the consensus, the export, the
  quality numbers or the reviewer's stats, and the work counts as approved.
  Sent-back work cannot be revised while its dispute is open. The annotator
  can withdraw an open dispute, and a dispute that nobody but the deciding
  reviewer could settle is refused with a message that says why
- Disputes are on for existing projects from the moment this is deployed: the
  window defaults to 14 days, so every send-back and correction of the last
  14 days can be disputed at once. Set "Dispute window" to 0 in a project's
  settings to keep disputes off there
- Low agreement, off by default: with an agreement threshold set, a task
  whose accepted answers agree less gets up to three extra annotators (one by
  default) through the normal queue, then goes to a new Adjudication tab. A
  reviewer or manager who did not label it settles it with one of the answers,
  the consensus or an answer of their own, and a reason; that answer becomes
  the task's consensus. A task waiting for it has no consensus, in the
  export either. The JSONL export has `consensus_source` (`majority` or
  `adjudicated`), the CSV export a `task_status` column, the quality page counts both, and batch pages filter by the
  new status. Existing projects are unchanged and completed tasks are never
  reopened
- A project that compares two answers can name the columns that say which
  model wrote each side. Annotators and reviewers do not see them, and they
  are not sent to a language model
- Results by model, linked from the Quality tab: an order of the models with a
  range for each place, wins, losses and ties per pair, mean scores and how
  often side A won, with a filter by a field of the row and a CSV
- The import page names the hidden columns, and the message after an import
  counts the rows that name no model
- Signs of careless work: a daily job tells managers when someone gives one
  answer far more often than others or many times in a row, hands in long
  texts faster than they can be read, or shares wrong answers with someone
  else. A sign is no proof and changes nothing by itself
- A manager can look at the tasks behind a sign, have all further work of the
  person reviewed, or put the sign aside with a reason
- The demo data has another project, _Reasons for returns_, with a sign to
  look at
- The consensus holds the most given value of each attribute, open on a tie
- The quality page counts agreement and gold accuracy for each attribute,
  apart from the scores for the places, which do not change
- The comparison of two answers says which attributes differ
- Model runs, linked from the Quality tab: upload what a model answered to
  labeled tasks and see the share right with its range, precision, recall
  and F1 per label, and what it took for what, for every labeling kind
- Each number of a run leads to its tasks, with both answers next to each
  other. Tasks where several people agreed and the model did not are a list
  of their own
- Up to four runs side by side on the tasks all of them answered, with the
  tasks one got right and another did not
- Only managers see model runs. The answers are never suggestions and never
  shown to people who label, review or receive the work
- Half-right answers in a tree count in part in agreement and gold scores,
  with the exact match next to them

### Pay and export

- Closing a pay period as paid. On `/payouts` an admin closes a period that
  is over; the report is copied into a pay run with its own CSV that never
  changes, and the work in it is marked so it is in one run only. Runs are
  never reopened or changed. Work that would become payable on a closed day
  later is paid in the next run instead. `/earnings` shows paid and not yet
  paid work, and closings are in the audit trail
- A claim a manager releases on an hourly project is paid the working time
  its draft saves recorded, credited like a submission's time, so the same
  minutes are not paid twice. It shows on the payouts and earnings pages as
  time without a task. On per-task projects nothing is paid for it
- Earnings page: everyone sees their own pay for a date range, split into
  what is payable, what is waiting for review and what was sent back, with
  the rules it is counted by
- The rate and pay mode are frozen on a submission when it is made. Changing
  a project's rate no longer reprices earlier work, and a project whose rate
  changed shows one line per rate on the payouts page and in its CSV.
  Submissions from before this change were given their project's rate of the
  day of the upgrade
- Work now counts in the period it became payable: the day a reviewer
  approved or fixed it, or the day it was submitted when no review was
  needed. Before, it counted on the day it was submitted
- Time spent revising sent-back work is added to the active time, which is
  paid on hourly projects. It is saved with the revision draft, so a reload
  does not lose it. A revision is credited at most the project's time limit,
  and a task at most three time limits in all. A person's time is credited
  once: the stretches of their time already credited are kept, and any
  submission or revision is credited only the time of its own window that no
  other work took, so several sent-back submissions handed in together, or a
  revision made while a claim is held, do not pay the same minutes twice,
  whatever order they are handed in
- New export formats: YOLO and Pascal VOC (a zip with one file per image) for
  box projects and CoNLL BIO tags for entity projects
- Exports name annotators by a pseudonym that is stable within a project.
  `annotators=email` in the download address gives the email address as
  before
- Exports are written as a stream, task by task, so a large project no longer
  has to fit in memory
- The CSV export has three more columns at the end (`submitted_at`, `answer`,
  `data`), and a cell that starts with `=`, `+`, `-` or `@` gets a quote in
  front so that a spreadsheet does not run it. The payout and quality CSV
  files are guarded the same way
- The JSON Lines and CSV exports can be imported again: tasks come back with
  their data and external id, and the consensus as the gold answer

**Upgrade note.** The day work became payable is stored from this version on
(`Assignment.payableAt`). The migration sets it to the submission date for
every piece of work that is already accepted when the migration runs, so
every past pay report is unchanged: a period that was paid shows the same
total as before, and nothing in it is owed again. Work accepted after the
upgrade gets the new rule: the review date, the submission date where no
review was needed, or the date of the overturn for a send-back that a dispute
overturned. Work submitted before the upgrade and approved after it counts in
the period of its approval.

- Versions of the dataset on the Export tab: the results of the finished tasks
  at one moment, from all of them or from a filter of the task table, in every
  export format. Nothing done later changes one
- Every task of a version is in train, validation or test, and stays there in
  every later version of the project. A part can be downloaded alone
- Two versions can be compared: tasks with another label, added and gone, with
  the answers side by side
- A task that is deleted leaves the versions with its answers, and they say
  which ones are missing
- `GET /api/v1/projects/:id/versions`, `.../versions/:number` and
  `.../versions/:number/export`
- Making, renaming, deleting and downloading a version are in the audit trail
- Bonuses and corrections: an admin can add to somebody's pay or take off,
  with a reason the person reads. Lines are never changed, and larger ones
  need a second admin
- A pay total below zero carries over into the next period instead of showing
  as money owed
- Projects can pay reviewers for each decision. Off unless you set a rate
- The pay CSV has a type, a day and a reason for each row as soon as a period
  holds more than work
- The cost, estimate and budget on the Progress tab include pay for reviews
  and the lines that name the project
- Earnings are in the menu for reviewers and managers too
- API tokens have scopes: read, import and manage. Existing tokens keep what
  they could do; a new one gets read alone unless more is ticked
- The API can make and change projects, launch, pause and archive them, pause
  and prioritise batches, set gold answers, hand in suggestions for tasks that
  exist, and list people with their numbers
- Writes through the API take an `Idempotency-Key`, and the audit trail names
  the token
- An OpenAPI 3.1 description of the API at `/api/v1/openapi.json`, and
  `docs/api-calls.md` made from the same table
- Changing a project's settings by API needs `If-Match`. The settings page
  also says when somebody changed them while it was open, instead of
  overwriting them
- Exports say `imported` as the source of an answer from another tool
- Exports on a schedule: a project writes its labels to the folder or bucket
  of the server by itself, on days and at an hour in UTC, with a list of the
  files, their size and what went wrong
- An export can hold only what is new since its last file: finished tasks
  and changed results, and in a second file the tasks that were opened again
  or deleted
- Admins and project managers get a notice when a scheduled export failed
  twice in a row
- Automations can write a scheduled export, for example when a batch is done
- A Python client and a command `labeling` in `python/`: import rows, data
  frames or files, wait for a batch, read results as rows or data frames,
  and download exports and versions of the dataset. A broken upload is tried
  again and never imported twice. It is installed from the repository, see
  `docs/python.md`
- `GET /api/v1/projects/:id/batches/:batchId` says how far a batch is, with
  the scope `read`
- `npm run test:python` checks the client against the running app, and CI
  has a job for it
- `label_paths` and `label_names` in the CSV export, `paths` and `names` in
  the JSON Lines export, `gold_exact` in the quality CSV, for projects with
  labels in a tree

### Operations

- Webhooks per project: a signed request when a task is complete, is opened
  again or a batch is done, tried again for a day, with every attempt on a
  page and a test button
- The task lookup of the JSON API also takes `?id=`
- New variables `WEBHOOK_INTERNAL_HOSTS` and `PUBLIC_URL`. `TOTP_KEY` now
  also encrypts the secrets of webhooks, and the `worker` service needs it
- Automations per project: when a batch is done, a task goes to
  adjudication, work is sent back, gold accuracy or the queue falls under a
  value, or at a time of day, tell people, call a webhook, or change the
  priority of a batch or pause it. Every run is listed with what it did or
  why it failed
- An automation can propose to review all of a person's work or to take them
  off the queue. A manager decides, and can end it on the automations page
- The audit trail shows what an automation did under its name
- `ANTHROPIC_API_KEY`, passed to the app and the worker by the compose file.
  New dependency: `@anthropic-ai/sdk`
- Jobs that wait for another service run beside the others
- The compose file has no sample `SESSION_SECRET` any more: without one the
  container makes a random secret on its first start and keeps it in a
  volume. Production refuses a published sample value
- Rate limits shared between processes: the sign-in, second-step and API
  limits count in an UNLOGGED PostgreSQL table, one statement per attempt,
  so a restart no longer clears a lockout and two app processes do not each
  allow the full limit. A lockout is still recorded once
- Two-step sign-in: an authenticator app's six-digit code after the
  password, set up on the account page with a QR code drawn on the server,
  and ten one-time recovery codes. The secret is encrypted with `TOTP_KEY`,
  a code works once, and wrong codes are limited per account and client
  address (`TRUST_PROXY=true` behind a proxy). Admins can require it for
  admins and project managers and reset someone's second step on People;
  turning it on and a reset end other sessions. All of it is in the audit
  trail
- Background jobs that survive a restart: the suggestion rule runs as a job
  in the `Job` table, added in the same transaction as the batch. A loop in
  the app takes due jobs with `FOR UPDATE SKIP LOCKED` and a lease, puts a
  failed one back with a growing delay and stops after its attempts. With
  `JOBS_IN_WEB=false` a `worker` service runs the jobs instead. A run cut
  short by a restart goes on by itself
- Backup status the app can see: the backup service writes a row to
  `BackupRun` after every dump attempt, and admins see "The last dump failed"
  or "No dump for N hours" on the dashboard's needs-attention list, with the
  last good dump. Nothing is said before the service has written a row. The
  restore check leaves the table out of its row count comparison
- Sign out everywhere: a button on the account page signs you out in every
  browser, and admins can end a person's sessions on People. Setting a
  password, your own or someone else's, ends the other sessions too; the tab
  that changed its own stays signed in. Cookies made before the upgrade keep
  working. API tokens are left alone and listed with Revoke. Both actions are
  in the audit trail. Removing a person also ends their sessions and revokes
  their API tokens in that organisation
- A JSON API under `/api/v1/`: list and show projects, upload a batch (with
  an `Idempotency-Key` so a retried upload does not double it), download the
  labels in any export format and look a task up by its external id. It
  answers JSON errors (401, 403, 404, 405, 429), never a redirect
- API tokens on the account page: shown once and stored as a hash, read-only
  unless writing is asked for, with an expiry, a last-used time and revoke.
  A token has its person's current role and sees what they see. Each token
  may make 120 requests a minute
- Audit trail: every change managers, reviewers and admins make to projects,
  settings, pay, schema, batches, members, qualification, gold tasks,
  reviews, disputes, adjudication and people is recorded in the same transaction as the
  change, and so are sign-ins, lockouts of known accounts and the three
  downloads. A settings entry says which fields changed, from what to what;
  the instructions as two lengths. Entries hold no passwords and no answers
- `/audit` for admins lists the whole organisation's trail with filters for
  person, action, project and days, in pages, with a CSV download. The
  project's activity tab has pages too
- Entries are never changed or removed: the database refuses it. They keep
  the actor's name and stay when the account or the project is deleted
- A `backup` service behind a compose profile dumps the database once a day
  into `./backups` and keeps the newest seven dumps; `backup once` takes a
  dump right away and `backup restore <file>` loads one into a new database
  that takes the place of the old one in a single transaction, only when the
  load worked
- CI puts the demo data into the test database, dumps it, restores the dump
  into a scratch database and compares the row counts, and runs the daily
  loop and the pruning against made-up clocks
- Faster on large projects, with the same results: a claim passes over
  tasks that are full (waiting for review) on a counter of taken slots that a
  database trigger keeps, instead of counting each task's assignments; the
  quality page reads its rows in two statements instead of nested relations;
  the check of what stored work uses from the schema takes apart each
  different answer once. Measured on 200,000 tasks: the quality page from
  about 25 s to 4 s, the schema check from 2 to 3 s to under 1 s, the
  dashboard count and a claim past 80,000 full tasks about three times faster,
  a shuffled claim about six times faster
- An annotator's page on the quality tab has pages instead of the latest 50
- Gold tasks can be managed after import. A manager can change the expected
  answer with a reason (the old answer, who, when and why are kept), see what
  a rescore would change and apply it, retire a gold task and bring it back,
  and make gold tasks from completed tasks, one by one or several from the
  batch page. A rescore only changes gold scores: accepted work stays
  accepted and paid, and past qualification attempts are not regraded
- After submitting a gold task, annotators see their score and the expected
  answer. A project setting, "gold feedback", controls it. It is on for new
  projects and off for every project that exists when this is deployed,
  because turning it on shows annotators the expected answers of the gold
  tasks they have already submitted
- Nothing on the work page tells a gold task from any other. The page no
  longer gets any id of the task: it shows a short reference cut from the
  claim's id in place of the external id, and managers find a task by that
  reference on the task page and in the batch search. A gold copy is placed
  among the open tasks of a batch that is being worked on and is never handed
  to someone who labeled its original or an earlier copy
- Quality page: the gold tasks with the lowest average score. Batch progress
  no longer counts gold tasks and test questions, which never complete
- `FILES_DIR` or the `S3_` variables set up the storage; both empty, nothing
  changes
- The backup service copies the pictures of the folder after each dump, and a
  restore puts back missing ones
- `npm run test:browser` takes a task of each kind through the whole app in a
  real browser, and opens every page on a phone and on a desktop
- The storage for files also takes scheduled exports, under `exports/`. They
  are not part of the backups. A bucket should have a rule that aborts
  incomplete multipart uploads (docs/files.md)
- A portal without the demo data is set up in the browser: `/setup` makes
  the first organisation and its admin, with a code from the server's log.
  With Docker set `SEED_DEMO=false`
- The dashboard of a new organisation lists the first steps for its admins
  until one of them puts the list away
- `docker-compose.server.yml` and `docs/server.md`: a server with a proxy
  and a certificate
- A workflow that publishes an image for x86 and ARM for each version tag
- The demo data is only added to a database without an organisation, and
  `SHOW_DEMO_LOGINS` follows `SEED_DEMO` in the compose file
- `/metrics` has numbers for Prometheus: requests by route, background jobs,
  webhooks, mails, calls to the language model, backups and database
  connections. It is off until `METRICS_TOKEN` is set
- The log is one JSON line per request, job and error, without addresses,
  names or texts; `LOG_FORMAT=text` writes it for people
- Every answer has an `X-Request-Id`, and the error page shows it, so an
  error somebody reports can be found in the log
- Admins have a page that says how the server is doing and what to do about
  it: jobs that stand still, mail that does not go out, webhooks, backups,
  slow pages
- `docs/monitoring.md` says what each number means, with alert rules
- A public demo: with `PUBLIC_DEMO=true`, on a database of its own, every
  visitor gets an organisation with the demo data for a day, without an
  account, and changes between the roles with one click. What reaches out of
  the app is off there. See `docs/public-demo.md`
- New variable `PUBLIC_DEMO`, passed to the app and the worker by the
  compose file, and `VITE_DEMO_URL` for the build of the product site

### Fixes

- The Docker image starts with the demo data again; a file the demo needs was not
  in it
- A key pressed the moment a page appears is no longer lost
- The quality page, the members page and the results of a quality audit fit
  on a phone
- Reviewers no longer get a link to a batch page that is closed to them
- Deleting a batch waits for tasks that are being moved into it
- With gold spacing on, annotators claiming at the same moment could get a
  gold task as their first task of a session, while a regular task they could
  have had stayed one answer short, because the regular tasks being claimed
  by others were passed over. A claim now waits for those instead
- `aria-sort` on the quality table sits on the column header, not on its
  button
- A page with two pairwise interfaces had the `rationale` id twice
- The chart on the quality page has its numbers in words, and the gold flag
  is said as well as shown

- A task could stay open for good with its overlap met when its last
  submissions were accepted at the same moment. The task is now locked while
  its accepted submissions are counted
- On a database whose time zone is not UTC, a task with a live claim could be
  handed to a second annotator, and the daily chart put submissions on the
  wrong day
- A work form posted twice around the time limit could turn the stored
  submission into an expired claim. Skipping and releasing are guarded the
  same way
- The work page starts fresh for every task: the previous task's answer and
  working time no longer carry over after "Submit and next". The review page
  does the same for the score, the feedback and an open fix
- Entity and box tasks with nothing to label could not be submitted: the
  button stayed off until something had been marked and removed again. The
  qualification test has a "Nothing to label here" button for such a question
- Box projects: the drawing layer no longer goes missing after a reload, when
  the image came from the browser cache before the page was ready
- The first click on a question of the qualification test counts
- The audit page fits on a phone
- An approved answer is not exported with the score of an earlier send-back
  when the server's clock was set back in between
- The gold panel on the task page no longer shows twice
- Behind an HTTPS proxy, with `TRUST_PROXY=true`, drafts, comments, uploads
  and the other background calls of a page are no longer refused with 403

## 1.0.0 - 2026-11-08

First stable release.

### Projects and setup

- Organisations with admin, project manager, reviewer and annotator roles
- Projects with Markdown instructions (live preview, raw HTML shown as text),
  a JSON task schema checked while typing, overlap, time limit, review on/off,
  per-task or hourly pay rate; launch, pause, archive and duplicate
- Project members with qualification status; activity log of manager changes
- People page for admins: add members, change roles, set a new password

### Importing and labeling

- CSV and JSONL import into batches with per-line errors, gold answers in a
  `_gold` column, qualification test batches and example files
- Labeling interfaces for text classification, named entities, pairwise
  comparison with a rubric and rationale, and bounding boxes, with keyboard
  shortcuts
- Task queue with claims, time limits, automatic release, one extension per
  claim, skip with a reason and release; claims are safe under concurrency
- Active time tracking per task

### Review and quality

- Review queue with approve, send back with feedback, or fix; QA scores;
  annotators revise returned work and compare corrections
- Consensus answers and agreement per completed task
- Quality page: per-annotator approval, QA score, gold accuracy, speed and
  throughput, Cohen's and Fleiss' kappa, skip reasons, daily throughput chart
- Gold tasks scored automatically; qualification tests before claiming work
- Needs-attention list for managers, stats for annotators and reviewers

### Pay and export

- Payouts report for a date range and project, with CSV download
- Label export as JSONL, CSV or COCO, per project or batch

### Operations

- Docker image and compose setup with PostgreSQL, health check and demo data
- GitHub Actions CI: lint, format, typecheck, unit and integration tests, build
