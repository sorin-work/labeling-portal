# Quality metrics

The quality tab of a project (reviewers, project managers, admins) shows how
well people label and how much they agree. This page explains each number.

## Per annotator

| Column       | Meaning                                                                        |
| ------------ | ------------------------------------------------------------------------------ |
| Submitted    | Tasks submitted, gold tasks included                                           |
| Skipped      | Tasks skipped, with the reasons summarised under the table                     |
| Reviewed     | Share of their submissions a reviewer has decided on, gold tasks not counted   |
| Approval     | Approve decisions divided by all review decisions on their work                |
| Sent back    | How often a reviewer returned their work with feedback                         |
| QA score     | Average 1-5 quality score reviewers gave                                       |
| Gold         | Average score on gold tasks (see below); flagged ⚑ below 80% after 3 attempts  |
| Avg time     | Average active time per submission                                             |
| Tasks / hour | Submissions divided by total active time                                       |
| Spot checks  | Accepted work a reviewer picked and checked, and how many they would send back |

Approval, sent back and QA score only describe the reviewed part of someone's
work. With review sampling (below) or a backlog in the review queue that can
be a small part, which is what the Reviewed column is for.

A decision that a dispute overturned counts for nobody: it is left out of
Reviewed, Approval, Sent back and QA score, and out of the reviewer's own
numbers on their dashboard, which show it as "Overturned" instead.

Spot checks are picked by a reviewer, not drawn, so they lean towards work
somebody doubted. They have their own column and stay out of Reviewed,
Approval, Sent back and QA score, out of the reviewer's dashboard numbers and
out of the label export's QA score.

Click a name for that person's recent work in the project. The table can be
sorted by any column and downloaded as CSV.

### What was wrong

When reviewers send work back, fix it or would have sent it back in a spot
check, they can pick categories from the project's list. The section "What was
wrong" counts them, by annotator over the whole project and by week for the
last twelve weeks.

- A number is how many decisions named the category. One decision can name
  several, so a row can add up to more than the decisions there were. Work
  that was sent back twice counts twice.
- The text above the tables says how many of the decisions name a category at
  all. Where that is a small part, the counts say more about who picks than
  about the work. A project can require one, in its settings.
- A week starts on Monday in UTC and holds the decisions made in it, not the
  work handed in.
- Spot checks count here, unlike in the table above, and the text says how many
  there are. They are work a reviewer picked, so they lean towards doubtful
  work.
- A decision that a dispute overturned does not count, and neither does
  anything on gold or qualification tasks.
- A renamed category keeps its counts under the new name. A removed one stays
  as long as it has counts, marked "removed".

The CSV of the annotators has the same counts in its last column,
`what_was_wrong`, as `Missed entity: 4 | Wrong start or end: 1`.

On "My work" annotators see the categories next to the feedback, and what
reviewers found in the last 90 days for each project. Only their own work is
in it, and nobody is compared with anybody.

## Review sampling

A project with review on reviews every submission unless "Share to review"
in its settings is below 100. Then, for each new submission:

1. Until ten of the annotator's submissions in the project have gone to
   review, it is reviewed. Nobody's first work goes unseen.
2. If the annotator is flagged ⚑ in the table above, it is reviewed.
3. Otherwise chance decides, with the configured share as the probability.

A manager can also have all work of one person reviewed, whatever the share is
and also in a project without review: an automation proposes it ("When someone's
gold accuracy drops under 70%"), with the numbers, and a manager accepts. It
holds for new submissions until a manager ends it. What was accepted before
stays accepted and paid; it can be spot checked.

A share of 0 keeps only the first two rules. The outcome is decided once, at
submission, and never changes: the review page says why a submission is in
the queue, and the task page marks work that was accepted without review.
Work that is not picked counts as accepted straight away, completes its task
like approved work and is paid the same. Sent-back work always comes back to
a reviewer. Gold tasks are scored instead of reviewed, with or without
sampling.

### Review stages

With review stages ("Review stages" in the settings) the steps above decide
what the first stage looks at. Each later stage has a share of its own, of
the work that reaches it. In the table above, one version of an answer counts
once however many stages decided on it: as sent back if a stage sent it back,
else as corrected if one corrected it, else as approved. The QA score is the
average of the scores of all stages. A return from one stage to the one before
it counts for neither the annotator nor their approval rate, but its score
does.

### Spot checks

Work that was accepted without a review (the draw left it out, or the
project does not review) can still be looked at. On the annotator page and
the task page, reviewers and managers get "Spot check" next to such work. It
opens the review page in spot-check mode: a QA score, a verdict (fine, or
would have sent it back, which needs feedback) and feedback the annotator
sees on "My work". The work has been paid and may have completed its task,
so a spot check changes nothing: not the status, not the pay, not the task
or its consensus. It is stored as a review with `spotCheck` set and a
`review.spot_checked` audit entry. Each piece of work can be spot checked
once, gold tasks are not spot checked (they are scored), and a spot check
cannot be disputed, because it moved nothing.

## Gold scores

Gold tasks have a known answer and are mixed into the queue. Each submission is
scored from 0 to 1:

- **Classification**: 1 for the same labels; otherwise the overlap of the two
  label sets (Jaccard).
- **Labels in a tree**: what both answers share, see below.
- **Entities**: F1 over spans that match exactly (start, end and type).
- **Pairwise**: 1 for the same preference, 0.5 when one side is a tie, else 0.
- **Rankings**: one less the Kendall distance of the two orders. Every two
  responses are looked at: 1 when both orders say the same about them, 0 when
  they say the opposite, 0.5 when only one of the two has them in one place.
  The score is the mean, so 1 is the same order and 0 the order turned around.
  For A > B > C the answer A > C > B gets 2 of 3 pairs right, 0.67, and
  A > B = C gets 0.83. Scores and reasons are not looked at.
- **Boxes**: F1 over boxes matched one to one with the same label and an
  intersection over union of at least 0.5.
- **Custom forms**: the share of the questions in the gold answer that were
  answered the same. A multiple choice counts the overlap of the two sets; a
  rating or number is right or wrong, also when it is close. Free text is
  never scored, nor is a question the gold answer leaves open. A question the
  annotator was not asked because an earlier answer differs counts as wrong.
  One that only they were asked does not count, since the answer that opened
  it already does.

- **Conversations**: only what the gold answer says. A rating is 1 when it is
  the same and 0.5 when it is the next one on the scale, on scales of 4 or
  more; tags count the overlap of the two sets. Those are averaged for each
  turn and then over the turns. The turns together, the ratings of the whole
  and the turn where it went wrong (right or wrong) count the same. Rewrites
  are never scored.

**Attributes** of boxes and entities are not in the score. It is about the
place and the label, and a box that was missed would otherwise be wrong once
for itself and again for everything that is said about it. They are counted
on their own (`scoreAttributes`), on the objects both answers have: how many
of the values the gold answer gives are the same, texts compared without
regard to capitals and spaces. A value the annotator left open counts as
wrong, one the gold answer leaves open is not counted. The task page and the
annotator's gold check say it beside the score ("Attributes 3 of 4"), and the
quality page adds it up. Nothing else uses it: the qualification test and the
gold flag go by the score alone.

### Half right in a tree of labels

Where labels are in a tree, the right branch with the wrong label is half
right. An answer is taken with every branch on its way, and two answers score

`2 x labels on both ways / (labels on the one + labels on the other)`

| Answer                 | Expected                | Shared | Score        |
| ---------------------- | ----------------------- | ------ | ------------ |
| Shoes > Boots          | Shoes > Boots           | 2      | 1            |
| Shoes > Sandals        | Shoes > Boots           | 1      | 2 / 4 = 0.5  |
| Shoes (stopped there)  | Shoes > Boots           | 1      | 2 / 3 = 0.67 |
| Shoes > Boots > Hiking | Shoes > Boots > Chelsea | 2      | 4 / 6 = 0.67 |
| Bags > Other           | Shoes > Other           | 0      | 0            |

With several labels, every label on any way counts once. Only the exact answer
scores 1, so the quality page and its CSV (`gold_exact`) can say next to the
average how many gold tasks were exactly right.

The qualification test uses the same scores; the attempt passes when the
average, in percent, reaches the project's pass mark.

### Where gold tasks turn up

Without a setting, a gold task comes where its row was in the imported file,
so a block of gold at the top is done in the first minutes and never met
again. "Gold spacing" in the project settings ("about one gold task in every
N") spreads them out instead, for each annotator on their own: every task
they are handed is gold with a chance of 1 in N, whatever came before, so
there is no beat to count and nothing after a gold task is certain. The draw
is keyed with a secret that stays on the server. The first task of a session
(no submission in the last 30 minutes) is never gold, a cap stops a long run
of gold, and a gold copy is treated like any other gold task. When no regular
task is left the remaining gold tasks are still served, and when no gold is
left the regular ones are.

## Managing gold tasks

Gold answers are sometimes wrong, and a wrong one marks good annotators down.
On the page of a gold task a manager (admin or project manager) can:

- **Change the expected answer**, with a reason. The answer is checked like an
  imported gold answer against the project's schema as it is now. The old
  answer, who changed it, when and why stay in the task's history. Scores
  that were already given are not touched by the edit.
- **Rescore.** Once the expected answer differs from what some stored answers
  were scored against, the page says how many scores would change, whose gold
  accuracy moves and who would become flagged or stop being flagged. Nothing
  happens until the manager presses "Rescore". It recomputes from the stored
  answers in one transaction, so doing it twice gives the same scores as doing
  it once, and nobody is asked to label anything again. The button applies
  the plan the page showed and no other: if the expected answer or the stored
  answers changed in the meantime, nothing is rescored and the page shows the
  new plan to look at.
- **Retire** the task, with a reason: it is no longer handed out and its
  scores count for nobody. They are kept, so "Bring back" restores them. The
  page says beforehand whose accuracy moves.
- **Use a completed task as gold**, from its page or for several ticked tasks
  on the batch page or in the task table. The task is copied with its consensus as the expected
  answer (if that is still a valid answer for today's schema). The original
  and its labels stay as they are and stay in the export; gold tasks never
  are. The copy goes into a batch that still has open tasks, the one the
  manager picks or else the most recent, at the position of one of that
  batch's open tasks chosen at random, and it does not take the original's
  id. The copy is handed out to whoever that batch is for. The batches for the
  same people as the original's come first in the list, because a task that
  does not fit in among the others tells people it is gold.
  When no batch has open tasks, nothing is copied and the page says why.
  A task has one gold copy in use at a time, and a task and its copies count
  as one item: whoever labeled, skipped or holds one of them is handed none
  of the others.

What follows the scores, and what does not:

- Gold accuracy, the ⚑ flag, the "needs attention" list and the rule that
  everything from a flagged annotator is reviewed all read the current
  scores, so they follow a rescore or a retirement at once.
- **Pay does not.** A rescore or a retirement only changes gold scores. Gold
  work that was accepted stays accepted and paid, whatever the new score.
- **Qualification does not.** A qualification question's expected answer can
  be changed the same way, but past attempts are not regraded: score, outcome
  and "qualified" are stored results. New attempts are graded against the
  new answer. To let someone try again, reset their qualification on the
  Members tab.

The quality page lists the gold tasks with the lowest average score (at least
two answers). A gold task that most people miss is usually the one that is
wrong.

A corrected gold answer keeps its labels in use. The history of a gold task
is kept for good and the schema check counts the answers in it, so a label,
entity type or box label that an earlier expected answer used cannot be
removed from the project's schema afterwards, even when nothing else uses it
any more. The refusal says when it is a gold task's history that holds the
name. The way out is the one for any redesign: "Duplicate project", which
starts without tasks and without history.

### What annotators see

While working, nothing tells an annotator that a task is gold. The work page
gets the same fields for every task and nothing about gold. It gets no id of
the task at all: not the internal one, not the external id and not the id
column of the import row. In their place it shows a short reference cut from
the claim's own id, of the same form for every task, for the annotator to
quote when they report a problem; the task page shows it next to each claim
and the search on the batch page finds the task by it. A gold copy sits among
the open tasks of a batch that is being worked on, and people who would
recognise it from the original or from an earlier copy never get it. The
server does slightly different work for a gold submission than for a regular
one (no review sample, no task to complete), which is not hidden.

After submitting, an annotator sees their score next to the submission on "My
work" and can compare their answer with the expected one, if the project has
"gold feedback" on in its settings. A score is only shown next to the
expected answer it was computed against: after a manager changed the answer
and before the rescore, the submissions it affects show no gold result. With
the setting off annotators get neither, and that project's gold tasks also
stay out of the gold accuracy on their own dashboard, which would otherwise
move right after a gold task. Retired gold tasks are never shown as gold.

New projects start with gold feedback on. Projects that existed when this was
installed start with it off, because it would show annotators the expected
answer of every gold task they ever submitted; their managers can turn it on.

## Agreement

For classification and pairwise projects the answers are categories, so the
page shows:

- **Cohen's kappa** for each pair of annotators with at least three tasks in
  common. 1 is perfect agreement, 0 is what chance would give.
- **Fleiss' kappa** across all tasks with two or more answers.

They are described with the usual Landis and Koch bands (slight, fair,
moderate, substantial, almost perfect).

A custom form asks several questions and kappa needs one category per task, so
it reads the form's main question (`mainInput`), and the page says which one
that is. An answer that leaves that question open is not a rating. A form
without a main question shows the mean agreement of its completed tasks.

A conversation has many ratings, and turn 4 means something else in every
task. What can be compared across tasks is whether it went wrong at all, so
kappa reads that: two people who name different turns agree that it went
wrong. A project that does not ask where it went wrong has no kappa; the page
says so and shows the mean agreement of its completed tasks.

A ranking is no category: with four responses there are 75 possible answers,
and the columns stand for something else in every task. In the place of kappa
the page shows **Kendall's W**, the coefficient of concordance:

- For one task with m people and n responses, W = 12 S / (m²(n³ − n) − m ΣT). S
  is the sum of the squared distances of the rank sums from their mean, and T
  is the sum of t³ − t over the places that t responses share in one person's
  order. Responses that share a place get the mean of the ranks they fill.
- 1 is the same order from everybody. Orders made at random do not give 0 but
  about 1/m: 0.5 for two people, 0.33 for three. The page says that number
  beside W, because W has no bands like those of kappa.
- The page shows the mean over all tasks that two or more people ordered, and
  one number for every two people. Below 10 such tasks there is none, since a
  few tasks can give any W, and the page says how many there are.
- Two people who gave every response the same place agree, so that is 1.

Image classification counts as categorical, like text classification: its
label sets get kappa. Entity and box projects use F1 between annotators
instead; the page shows the mean agreement of completed tasks. When the
project has attributes, a table of its own says for each of them how often two
annotators who both have the object say the same, and how often the value is
right on gold tasks (`attributeQuality`, worked out when the page is opened
from the latest 1,000 tasks of each sort). An object only one of them has is
in the F1 and not in this table. When both left an attribute open, it is not
counted. Which kinds
are categorical is decided by `categoricalValue` in
`app/domain/agreement.ts`, which names every kind and has no default.
`isCategorical`, which the quality page asks, is derived from it, so the
two cannot disagree.

For labels in a tree both kappas are weighted: a pair of answers counts with
what they share (the score above) in place of 1 or 0, in what was seen and in
what chance would give. The page shows the plain kappa, for which only the same
answer counts, next to it. The bands are read from the weighted one. Projects
with a list of labels have the plain kappa they always had.

## Quality audits

The numbers above come from people inside the workflow: annotators compared
with each other, and reviewers who look at work while deciding on it. An audit
asks afterwards, of a random sample of what was accepted, how much of it is
right. How it works is in [architecture](architecture.md#quality-audits).

- **Error rate**: audited items found wrong, divided by the audited items.
  Items nobody audited are left out, and the page says how many. If those are
  the hard ones, the rate is too low.
- **Likely range**: the 95% Wilson interval. With 1 wrong of 20 the rate is 5%
  and the range 0.9% to 24%: a sample that small cannot tell a good batch from
  a bad one. With 10 wrong of 200 it is 2.7% to 9%. The range takes no account
  of how much of the pool was drawn, so with a large share it is wider than it
  has to be.
- Once everything that matched was audited there is no range: the rate is a
  count, not an estimate.
- **By annotator and by reviewer**: parts of the same sample, so each has fewer
  items and a wider range. Under 20 audited items the page shows the range but
  no rate. The lists are in order of items audited, not of the rate, since the
  highest of many small rates is mostly chance. When two ranges overlap, the
  difference can be chance too. For a statement about one person, make an audit
  of their work alone.
- **By category**: the audited items with at least one finding of the category.
  An item can be in several, so they do not add up to the error rate, and a
  right answer can have minor findings. The categories are the project's list
  as it was when the sample was drawn, so two audits can have different ones.
- Each item is judged by one auditor, and auditors err as well. The range covers
  the luck of the draw, not that. Two answers to the same task count as two
  items, though a hard task makes both go wrong more often.
- The rate is about the work that matched when the sample was drawn: not about
  work accepted later, and not about gold tasks or disputed work.
- **For clients**: a manager can show the result of a closed audit to the
  clients of the project. They read the rate, the range and the mistakes by
  category and severity, and what the sample was drawn from. They do not get the
  audit's name, its items or the tables by person, and an audit of one
  person's work cannot be shown.

## Signs of careless work

Managers see these on a person's page and in "needs attention". A sign is
something odd in the numbers, not a finding of guilt. Read the tasks behind it
first. How they are worked out is in
[architecture](architecture.md#signs-of-careless-work).

| Sign                                          | What was seen                                                      | What else it can be                                             |
| --------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------- |
| One answer far more often than others give it | A label on far more tasks than others give it, on 40 tasks or more | Another reading of the instructions; being the one who is right |
| One answer many times in a row                | 40 or more in a row where others give several answers              | Tasks of one sort in a row; a rule taken too literally          |
| Faster than the text can be read              | Half or more of 30 long texts at over 100 characters a second      | Texts they know; the answer is in the first lines               |
| The same wrong answers as someone else        | Two people who repeat 80% of each other's errors, 12 or more each  | They learned the task together and share a misreading           |

Which signs a labeling kind has:

| Kind                 | One answer, rows      | Pace              | Same wrong answers        |
| -------------------- | --------------------- | ----------------- | ------------------------- |
| Text classification  | the label             | the text          | the labels                |
| Image classification | the label             | no                | the labels                |
| Named entities       | nothing marked        | the text          | all entities              |
| Bounding boxes       | nothing marked        | no                | all boxes                 |
| Pairwise comparison  | A, B or tie           | prompt, responses | the choice and the scores |
| Custom form          | the main question     | the texts shown   | everything but free text  |
| Conversation rating  | whether it went wrong | the turns         | ratings, tags, the turn   |
| Ranking              | the order of letters  | prompt, responses | the order and the scores  |

The order of a ranking is taken by the letters on the screen: somebody who always
answers A > B > C > D did not read, and by the names of the columns it would
look like a different answer every time.

Pictures have no pace: they are seen at once. Texts under 400 characters have
none either. Where no time was measured, the time since the claim is used, which
can only make somebody look slower.

**How often it is wrong.** In simulations with made-up people, none of the honest
ones got a sign: 3,000 teams of 5, 800 teams of 20 and 100 teams of 100, with
one to three answers to a task, sorted files, batches per team, few tasks, no
gold, and people with strong opinions or a quick eye. Made-up people are not
real ones, so expect a wrong sign now and then. The one honest person who got
one was in a team of five where three pressed one key and there was no gold.

**What it misses**, on purpose or because it cannot know:

- Of made-up people who press one key on 80% of their 300 tasks or more, or any
  key within seconds of a long text, all were found. Of those who press one on
  half of their tasks, a third with one answer to a task and two thirds with
  two. A stretch of 60 tasks in a row was found 9 times out of 10.
- Two accounts are found only through errors on tasks with a right answer or a
  result. With gold on every fifth task a fourth to a half of the pairs in teams
  of 5 and 20 were found and none in a team of 100; with gold on every
  fifteenth, none.
- No sign is possible for somebody who is alone on their batch, with one other
  person, for an answer that others give nearly always as well, or for two people who
  share errors where only two answers exist.
- When most of a team is careless and there is no gold, nobody can say from the
  numbers who is.

Gold tasks and a small share of reviews make every one of these better.

## Suggested answers

When tasks carry suggestions (see `docs/architecture.md`), the quality page
shows, for each annotator, how many of their submissions had one, the share
they handed in unchanged and the average time on them. It also scores the
suggestions on gold tasks against the gold answers with `scoreAgainstGold`,
per source (the import file or API, or the rule). That costs nothing and says how good
the rule is before anyone relies on it.

When tasks have suggestions from the import file or the API, gold tasks have
none and the project has no rule, gold tasks are the ones without a suggestion, and the page says that gold can
be told apart.

Suggestions are not answers. They never count in consensus, agreement, gold
scores or pay. But every annotator of a task sees the same suggestion, so
agreement and the consensus lean towards it, and the page says so.

### With and without a model's suggestion

A run of a language model leaves out a share of the tasks on purpose (10%
unless the project says otherwise), drawn at random. The quality page compares
those with the tasks the model was asked about:

| Figure                 | From                                                                     |
| ---------------------- | ------------------------------------------------------------------------ |
| Agreement              | mean agreement of finished tasks with two or more answers, without gold  |
| Gold accuracy          | mean score on gold tasks that are not retired                            |
| Time per task          | median active time of a submission                                       |
| Sent back or corrected | share of the reviewed submissions; spot checks and overturned ones apart |

- The groups are the tasks the model **was asked about** and those it was not.
  A task for which it had no usable answer stays in the first group. Those can
  be the hard ones; taking them out would make the first group look better.
- Tasks that were handed out before the run are in neither group.
- Each figure stands with its number of cases. Under 50 in either group the
  page says that a difference is most likely chance. That is a rule of thumb
  and not a test: 80% and 90% from 50 cases each can still be chance.
- Higher agreement alone is no good sign, since everybody saw the same
  suggestion. When agreement is at least five points higher and gold accuracy
  is not higher, with enough cases for both, the page says that this is what
  agreeing with the suggestion looks like.
- The groups differ in nothing but the draw as long as one share was used. When
  the share changed between batches, the batches differ too.

**Work from another tool** ([moving over](moving-over.md)) has no agreement
here and is in none of the numbers of a person. The page counts such tasks
among the completed ones and says how many there are.

## Results by model

For a project that compares two answers, when its settings name the columns
that say which model wrote each side. Admins and project managers open the page
from the quality page. A project that ranks several responses has a page of its
own kind, [see below](#results-of-a-ranking).

**What counts.** Every accepted answer once, as it stands after review
(`finalAnswer`). Gold tasks and test questions are left out. How a task was
settled in adjudication is no further answer. An answer to a row that does not
name both models counts for the sides only; one that compares a model with
itself counts for the sides and the mean scores.

**The order** comes from a Bradley-Terry model: each model has a strength, and
the chance that one is preferred over another is its share of the two
strengths. The strengths are the ones that make the answers most likely.

- A tie is half a win for each side.
- Every model also gets one tie against an imagined average model. Without it
  a model that won every time would be infinitely strong. It weighs as much as
  one answer: with a hundred it is not seen, with three it keeps a model near
  the middle.
- "Would be preferred" is the mean chance against each of the other models in
  the table, so 50% is average. It differs from the plain share of wins when
  models were compared with stronger or weaker ones.
- Models that never met, not even through others, are shown in separate groups
  without an order across them.

**The ranges** come from drawing as many tasks as there are, with replacement,
1,000 times (fewer above 10,000 tasks, never under 200), and fitting each draw.
The middle 95% of the draws is the range. Tasks are drawn and not answers,
because several answers to one task are not independent. The draws start from a
fixed number, so the same answers always give the same page. A model with fewer
than 20 tasks gets no range. A range says what chance could do; it says nothing
about tasks that do not look like the ones you care about.

**Side A or side B.** How often response A was preferred, ties apart, with a
95% range by task. The page warns when the range leaves out one half and the
share is at least five points off. The order does not correct for such a pull.
It harms the models that were mostly on one side (65% or more), and the warning
names them. Put each pair on both sides equally often in the file.

**Mean scores** are plain means over the answers that scored the dimension.
They do not allow for how hard a model's tasks were.

With more than 40 different names the page shows no order: such a column most
likely holds something else.

### Results of a ranking

The same answers count, once each. For every model the page has:

- **Average place**: the mean of the places of its responses, where those that
  share a place get the mean of the places they fill.
- **Came first**: the share of its responses in the first place. A first place
  that two share counts one half for each.
- **Placed above**: the share of the other responses of the same tasks that it
  was placed above, a shared place counting one half. 50% is the middle.

The table is in the order of "placed above". Where all tasks have the same
number of responses that is the order of the average places; where they do not,
an average place of 2 can be second of six or last of two, and the page says
so. The ranges are 95% ranges with the tasks as what was drawn, and a model with
fewer than 20 tasks gets none. A response whose row names no model is left
out, and the others keep their place. There is no side to look at, since
everybody sees the responses in an order of their own.

## Model runs

How good a model is on tasks that people labeled. An admin or a project manager
uploads its answers under Quality, "Model runs". Nobody else sees them.

**The file** is CSV, TSV, JSON or JSON Lines with a line per task. `task_id` is
the id an export gives. `external_id`, `_id` or `id` is the id from the import,
or else the task id. The answer is under `prediction` or `_prediction`, in the
form [an import takes](import-export.md#suggested-answers-_prediction). Lines
that name no task, or no single one, a task that is not compared, a gold task,
a task that came before, or that hold an answer the schema does not allow are
left out and listed with the reason. They do not count as wrong, so look at how
many there are.

**What it is compared with** is the result of each finished task, as the label
formats of an export have it. A **version of the dataset** never changes, and
neither do numbers made with one. The finished tasks **of the project** or **of
a batch** are the ones of the moment you look. Gold tasks and test questions are
left out. The page says which it is, how many answers had nothing to be compared
with and how many results the model gave no answer to.

**Right** is a whole task that would score 1 as a gold task, and the mean score
is the [gold score](#gold-scores). The range next to the share of tasks right is
the 95% Wilson interval.

| Kind           | What is compared, and when it is the same                                                                   |
| -------------- | ----------------------------------------------------------------------------------------------------------- |
| One label      | The label                                                                                                   |
| Several labels | Each label, there or not. Which one was taken for which nobody can say                                      |
| Entities       | Type, first and last character. The same type on nearly the same spot is counted as missed, and named apart |
| Boxes          | Label and an overlap of one half (IoU 0.5), one to one, the best pairs first                                |
| Two responses  | The preference. Rubric scores and reasons are left out                                                      |
| Form           | Each question the result answers. Numbers have to be equal, free text is left out                           |
| Conversation   | Each rating, the tags, and the turn where it went wrong. Rewrites are left out                              |
| Ranking        | The best response, and every two of them: the same one placed higher, or the same place                     |

An entity or a box that is left over on both sides and shares half of its place
with one of another label was taken for something else. A project that asks for
free text only gets a sentence in place of numbers.

**Per label**: precision is the share of what the model said that is in the
results, recall the share of the results it found, F1 is 2 × found / (in the
results + said by the model). With 90 bugs in the results, 80 called a bug and
72 of those right: precision 72/80 = 90%, recall 72/90 = 80%, F1 144/170 = 85%.
A dash means there was nothing to divide by. The mean F1 counts rare labels as
much as frequent ones. For ratings the page says how many steps the model is
away instead. Up to twelve values stand in a table of what was taken for what;
with more, each label lists what it was taken for and the most frequent mix-ups
follow.

**Wrong, people agreed** are the tasks where at least two people gave the
result, all of them the same, and the model said something else. Look there
first for what the model has not learned, and at the tasks every model gets
wrong for results that may be wrong themselves.

**Each number leads to its tasks**, with the result and the model's answer. Tick
some or take all, and move them to another or a new batch, export them or use
them as gold. For a second look by people, move them to a new batch and draw a
[quality audit](#quality-audits) from it. Reviewers and clients can see the name
of a batch, so do not write into it what the model said.

**Side by side**, runs are compared only on the tasks all of them answered and
met the same result for; the page says how many that are and how many it leaves
out. It shows what one got right and the other did not. Look at the ranges
before you pick a winner: with a hundred tasks, a few points are chance.

## Checks before a submission

A manager can set rules under Settings that look at an answer when it is
handed in, for the first time or after a revision:

| Rule                         | Looks at                                                      | Kinds                |
| ---------------------------- | ------------------------------------------------------------- | -------------------- |
| Working time too short       | the working time of the page, at most half the time limit     | all                  |
| Text too short or too long   | the characters of a text                                      | pairwise             |
| Words that must not be used  | whole words and phrases from a list, capitals not minded      | pairwise             |
| Repeated text                | the share of words that came up before within fifty words     | pairwise             |
| Same text as their last ones | up to 20 of the annotator's own last answers in the project   | pairwise             |
| A label that needs something | another label, or a text of some length, when a label is used | all but single-label |
| Too many or too few marks    | the number of entities or boxes, all or of one type           | entities, boxes      |

Each is a **block**, which refuses the work and says why, or a **warning**,
which the annotator can hand the work in over. The warnings they left standing
are kept with the submission and shown on the review page. A reviewer's own
correction and the qualification test are not checked.

The working time is what the browser counted, cut down to the time since the
claim. It catches answers given without reading. It does not show what someone
did in that time, and a browser that was tampered with can claim all of the
time since the claim, so it is no proof of work.

The quality page counts for each check on how many claims it found something
and how many of those were handed in anyway. A claim counts once for a check,
however often it was tried. A check that most people ignore is usually set
too strictly. A check that was removed stays in the table while it has counts.

Gold tasks are checked like any other task, with the same messages.

## By version of the instructions

Once the instructions were changed, the quality page has a table with one row
per version: submissions, approval rate, average QA score and gold accuracy,
counted by the rules of the table of annotators. It answers whether a change
helped. Work counts for the version the project had when it was last handed in;
work from before versions were kept has a row of its own. Agreement is not
split, since the answers to one task can come from two versions.

## Consensus

When a task has as many accepted answers as the project's overlap, they are
merged:

- Classification and pairwise: majority vote (no answer on a tie); rubric
  scores are averaged, for the dimensions the rubric has now and over the
  answers that have a score for them.
- Labels in a tree, one per task: level by level. Of the answers that agree so
  far, the label most of them have on the next level wins, and stopping at a
  branch counts as a vote. A tie on any level leaves the task without a
  consensus. The agreement is the mean of what each answer shares with the
  result; on a tie, with the answer that shares the most with all of them. Two
  annotators in the same branch agree 75%, two with nothing in common 50%, as
  in a list.
- Labels in a tree, several per task: the labels more than half are behind,
  where a label also counts for the branches it is in; of these the deepest
  that can be an answer. The agreement is the mean share of people behind each
  label on any way.
- Rankings: by the average place. Every response gets the mean of its ranks over
  the answers, where responses that share a place get the mean of the ranks
  they fill, and the averages from low to high are the order. **Equal averages
  share a place.** In a project without shared places there is then no
  consensus, as when a comparison splits evenly: which column comes first in
  the file must not decide. Rubric scores are averaged; reasons are not merged.
  The agreement is the mean over every two answers of how alike they are, by
  the score of a [gold task](#gold-scores).
- Entities: spans marked by a majority of annotators.
- Boxes: boxes clustered by label and overlap; clusters drawn by a majority are
  averaged.
- Attributes of the spans and boxes that were merged: the value most of the
  annotators who have the object gave. Leaving it open counts like a value, so
  one of three does not speak for the others. A tie leaves it open, a required
  one too: an open attribute in a result says that nobody knows, and the task
  page shows it. Texts are the same when they differ only in capitals and
  spaces, and the result has the spelling most of them
  used. With one answer its
  values are the result.
- Custom forms: question by question.
  - Single choice and yes/no: the most given answer, none on a tie. Multiple
    choice: the choices more than half picked.
  - Rating and number: the median, if more than half gave one. Between two
    ratings or whole numbers it is rounded down, so the consensus always holds
    values a person could have entered and can become a gold answer.
  - Free text is never merged. The texts are in the submissions and in the
    export. Only when a single answer is all there is, it is the consensus as
    it stands, texts included.
  - A question that was only asked in some cases is decided by those who were
    asked. It is part of the consensus only when the consensus itself would
    ask it.
  - A question without a result is left out and the others stay. There is no
    consensus at all when nothing is left.
- Conversations: turn by turn.
  - Ratings, of a turn and of the whole: the median, if more than half gave
    one, rounded down between two. Tags: those that more than half chose at
    that turn.
  - Where it went wrong: the turn most people named, "nowhere" included; left
    out on a tie.
  - Rewrites are never merged. They stay with the people who wrote them, on
    the task page and in the export.
  - Agreement is worked out for every turn (how close the ratings are, and the
    share of people behind each chosen tag) and averaged over the turns. The
    turns together, the ratings of the whole and the turn where it went wrong
    then count the same, so a long conversation does not drown the last two. A
    project that only asks for rewrites has no agreement.

The agreement of a form is the mean over the questions that at least two
annotators were asked, free text aside: for choices, yes/no and numbers the
share behind the most given answer, for a multiple choice the share behind each
chosen answer, for a rating how close the ratings are (4 and 5 out of 5 are
75% alike). An optional question left open counts as an answer of its own.
Questions weigh the same, so in a long form a split on one important question
moves the number little. A form of nothing but free text has no agreement, and
an agreement threshold lets its tasks complete.

## Low agreement: extra annotators and adjudication

Off by default: while a project has no agreement threshold every task
completes once it has its accepted answers, ties included, as described above.

With a threshold (a whole percentage in the settings), a task that has its
accepted answers is checked once, the same way for every kind: the agreement
of those answers (shown in whole percentages) is compared with the threshold.

- At or above it, the task completes.
- Under it, the task gets one more annotator (`Task.extraSlots`), until the
  project's number of extra annotators (0 to 3, default 1) is used. The extra
  annotator comes through the normal queue, so nobody who has labeled the task
  or a task of its gold group gets it. The consensus and the agreement are then
  worked out over all accepted answers, extras included.
- Still under it after the last extra, or at once with no extras, the task
  goes to adjudication.

Whether there is a majority plays no part: two against one under the threshold
is sent on like a tie. The number is the agreement each kind already has: the
share behind the most chosen label or preference for single-label and pairwise
projects (50% for one against one, 67% for two against one), the mean share
behind each chosen label for multi-label projects, for rankings how alike every
two orders are (50% is what chance gives), and span or box F1 averaged
over every pair of annotators. Attributes are not part of it. With an overlap of 1 the setting does nothing.

Tasks waiting for adjudication are listed on the **Adjudication** tab, the
longest waiting first. A task there has no consensus: what a majority of its
answers says, if anything, is kept apart (`Task.majority`) for the task page,
and exports show the task without a result. On the task page a reviewer or
manager settles it: with one of the accepted answers, with the majority's
answer when there is one, or with an answer of their own, checked like a
labeling answer. A reason is required. Nobody settles a task they had a hand
in: who submitted an answer, holds a claim, or corrected an answer in a review
(a fix) on the task or on a task of its gold group may not. The chosen answer
becomes the task's consensus, in the export as well, and who settled it, when
and why are kept on the task. A later review of one of the answers does not
change it. A task that waits for an extra annotator nobody is left to give can
be sent to adjudication from its page by a manager; the majority is worked
out then too.

Extra answers are paid like any accepted work, once each; adjudication does
not touch submissions, reviews or pay, and does not feed back into the
annotators' numbers. Changing the threshold or the number of extras later
does not reopen completed tasks: the rule is only applied to a task that is
still open.
