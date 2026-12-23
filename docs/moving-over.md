# Moving over from another tool

A team that has labels elsewhere does not start from zero. **Projects → Move
work over from another tool** (admins and project managers) reads an export of
the other tool, shows what is in it, and makes tasks with their answers.
Nothing is created before you have seen what comes over and what does not.

1. Export from the other tool, in one of the ways below.
2. Choose the file, and whether it goes into a new project or one you have.
3. Say what the answers become.
4. Press "Look at the file". The page shows the labels with how often each is
   used, a few examples, and every line that does not come over whole, with
   the reason. When something is missing, such as the names of numbered
   labels, it asks for that. A change asks for another look.
5. Create the project, or add the tasks to yours. A new project is a draft:
   set its instructions, team and pay before you start it.

A file has at most 20 MB and 5,000 tasks, like [an import](import-export.md#limits);
split a larger one. If the outcome is another one than the page showed, for
example because the project changed in the meantime, nothing is written and the
page shows it again.

## What the answers become

| Choice            | What happens                                                                                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Finished work** | The tasks are complete. Their answers are results: in every export, in versions of the dataset, on the task page and for clients. Nobody here did them, so they count for no pay, speed, score, limit or agreement |
| **Suggestions**   | The tasks are open and an annotator sees the answer as a start ([suggested answers](import-export.md#suggested-answers-_prediction))                                                                               |
| **Gold**          | The tasks are gold tasks with this expected answer                                                                                                                                                                 |

With finished work you can have **a reviewer look at each of them first**. The
tasks then wait under Adjudication, where a reviewer keeps the answer or gives
another. That is not a review: it is not paid and counts in no reviewer's
numbers. Reviewers see the project once it is started.

A task without an answer in the file comes in as an open task, or is left out,
as you choose.

**Several people, one task.** Names and addresses of people in the other tool
are not read and nobody gets an account. An answer that Label Studio marks as
ground truth is taken. Otherwise several answers to one task are merged the
way answers are here ([consensus](quality.md#consensus)). When they do not
agree, the task comes without an answer and is listed.

**An answer comes over whole or not at all.** A picture with one box that
cannot be read would otherwise look finished with a box missing.

## Label Studio

Export as **JSON**. JSON-MIN leaves out where things are, and is refused.

| In Label Studio                                                                                               | Here                                                                                    |
| ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `labels` on a text                                                                                            | Entities                                                                                |
| `rectanglelabels` on a picture                                                                                | Bounding boxes, from percent to pixels. A turned box is refused                         |
| one `choices`                                                                                                 | Text or image classification                                                            |
| one `taxonomy`                                                                                                | Text or image classification with [labels in a tree](import-export.md#labels-in-a-tree) |
| several questions of `choices`, `rating`, `number`, `textarea`, `datetime`, `pairwise`, `taxonomy`            | A custom form with one question for each                                                |
| polygons, brushes, points, ellipses, relations, video, audio, time series, questions about a single region, … | Refused by name. The rest of the file still comes over                                  |

- The export does not hold the labeling setup. The labels are those the
  answers use, so add the ones nobody picked under "Further labels". For a
  taxonomy write their whole path, such as `Shoes > Boots`. A
  question that somebody left open becomes an optional one.
- A project here asks one thing. When a file has entities **and** questions
  about the whole text, the page asks which of them you want. For the other
  one, move the same file over once more.
- Label Studio counts characters in two ways, depending on how the task was
  labeled. Each entity is compared with its text, and one that fits neither
  way is listed instead of placed wrongly.
- Skipped annotations and predictions are left out.
- Pictures that were uploaded into Label Studio have an address such as
  `/data/upload/3/1a2b3c4d-street.jpg`, which only that server knows. See
  [Pictures](#pictures).

## COCO

The `.json` file with `images`, `categories` and `annotations`. Boxes and
categories come over. Outlines and key points are left out, and a picture with
a crowd box (`iscrowd`) comes without an answer. The address is `coco_url`, or
else `file_name`. A picture without a box is asked about: nobody looked at it,
or nothing is on it. Without the `width` and `height` of its picture a box
cannot be placed; the page asks for the size.

## YOLO

A zip with the label files (`labels/…/*.txt`) and `classes.txt`,
`obj.names` or `data.yaml`. Without a list of classes the page asks for the
names. YOLO counts in shares of the picture and boxes here are in pixels, so
the size of every picture is needed. It is read from the pictures in the zip,
from those the project keeps already, or you give one size for all. Lines with
an outline or a turned box are refused.

## CoNLL

A word and its tag per line, with other columns in between if there are any,
and an empty line between sentences. BIO, IOB1, IOB2 and BIOES tags are read.
The file does not say where spaces were, so words are joined with one space.
Each sentence becomes a task.

## A data set from Hugging Face

Saved as JSON Lines or CSV (`dataset.to_json("file.jsonl")`). One column has
the text or the address of a picture and another the label; the page guesses
both and you can choose others. A column of words with a column of tags becomes
entities. Labels are often numbers whose names are on the page of the data
set: give the names in their order. `-1` is no label.

Parquet is not read, because reading it takes a large library. The page says
how to turn it into JSON Lines with two lines of Python.

## Into a project with a tree of labels

A file can name a label by its id, by its path (`Shoes > Boots`) or by its
name where only one label has it. A name that several labels have is listed
with their paths, and the task comes without an answer.

## From another Labeling Portal

The JSON Lines and CSV exports go into a project with a schema that fits. Set
that up first with a [template](routes.md) of the old project. The consensus of
each finished task comes over, the single annotations do not. COCO, YOLO and
CoNLL exports are read like those of any other tool and give back the same
labels. Where labels are in a tree and the project has other ids for them, they
are found by their paths.

This is another way in than the import page of a project, which turns the
results of an export into gold tasks
([importing an export again](import-export.md#importing-an-export-again)).

## Pictures

- **A web address** stays as it is. The browser of the annotator loads it, so
  it has to be reachable without the login of the other tool.
- **Only a name**: give the address where the files are, with `{file}` for the
  name or `{name}` for the name without its ending, such as
  `https://pictures.example.com/{file}`.
- **Or let the portal keep them**, when the installation has
  [storage for pictures](files.md). Send them on the same page, as files or in
  a zip. For a new project press "Create the project without tasks, to send
  its pictures" first.

A task whose picture is not found is left out and listed.

## Afterwards

The page of the batch says where the work is from and still lists what did not
come over, up to 500 lines. The task page and the activity say it as well, and
exports have `imported` as the source of the answer
([JSON Lines](import-export.md#json-lines)). Clients see these tasks like
others, without the name of the tool.

- Raising "Annotators per task" does not open such a task again.
- Rows that are in the project already are noticed, as on
  [any import](import-export.md#rows-that-are-there-already).
- [Results by model](quality.md#results-by-model) count what people answered
  here, so moved comparisons are not in them.
- No webhook, automation or message goes out for the tasks of a move. The next
  thing that happens to them sends one as usual.
- The batch can be deleted as long as nobody has worked on its tasks, no
  reviewer has settled one and no client has decided on it.
