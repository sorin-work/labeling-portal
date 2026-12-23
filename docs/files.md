# Pictures the portal keeps

Tasks can show pictures from any public address. Pictures that are not on one,
because they are private, can be sent along with an import instead. The portal
then keeps them in a folder or in a bucket, and gives them only to people who
may see their task.

This is off until a storage is set up. Without one the import page says nothing
about files, and a row that names one is refused as before.

The same storage takes the files of
[exports on a schedule](import-export.md#exports-on-a-schedule), in a part of its
own. What is said here about who gets a picture is not about them.

## Setting it up

One of the two. The app and the `worker` service need the same settings, and the
server does not start with half of them.

**A folder**, for small installations: `FILES_DIR=/app/files` in `.env` for the
compose setup, which is the `app-files` volume. Without Docker it is any folder
the app may write to. Several app servers need to share the folder.

**A bucket** of any S3-compatible service:

| Variable               | Default     | Purpose                                                    |
| ---------------------- | ----------- | ---------------------------------------------------------- |
| `S3_ENDPOINT`          |             | Address of the service, such as `https://s3.example.com`   |
| `S3_BUCKET`            |             | Name of the bucket, which has to exist and be private      |
| `S3_REGION`            | `us-east-1` | Part of the signature; many services take any              |
| `S3_ACCESS_KEY_ID`     |             | A key that can read, write and delete in this bucket       |
| `S3_SECRET_ACCESS_KEY` |             | Its secret                                                 |
| `S3_BUCKET_IN_HOST`    | `false`     | `true` for `https://bucket.host/` instead of `host/bucket` |

Uploads go from the browser of a manager straight to the bucket. So the
endpoint has to be reachable from there as well as from the server, over https
when the portal is, and the bucket needs a CORS rule:

```json
[
  {
    "AllowedOrigins": ["https://labels.example.com"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["*"]
  }
]
```

An address for an upload works for 15 minutes, also after the import has removed
the upload. What is sent then is never shown and no row knows it, so give the
bucket a lifecycle rule that deletes everything under `incoming/` after two days.

A long export is sent in parts. When the server stops in the middle, the parts
stay in the bucket, where no list shows them. Add the rule that most services
have for this: abort incomplete multipart uploads after two days.

Pictures are read through the portal, never from the bucket directly, so
annotators do not need to reach it.

The keys are the same in a folder and in a bucket (`files/<project>/<id>` for
pictures, `exports/<project>/<export>/<name>` for scheduled exports), so an
installation moves from one to the other by copying everything and changing
the settings.

## Importing

A field that holds a picture takes an address, as before, or the name of a file:

```csv
id,image
cat-1,cat-01.jpg
cat-2,night/cat-02.jpg
cat-3,https://cdn.example.com/cat-03.jpg
```

On the import page choose a zip, or the pictures themselves, under "Pictures".
They are sent at once, and stay there for another try when a row is refused.

- The whole name comes first. When you zip a folder every name in the zip has
  the folder in front, so the end of a path will do as long as only one file
  ends like that. Upper and lower case count.
- A name that is not in the upload can be that of a file the project has
  already. So an export can be imported again, and the API can name files that
  came in through the page. A file cannot be sent through the API yet.
- Another picture under a name the project has already is refused. It would
  otherwise change under the tasks that show it.
- Files of the upload that no row names are left out, and the page says how many.
- A file is imported completely or not at all, and so are its pictures.

| Limit                                                     |        |
| --------------------------------------------------------- | ------ |
| One picture                                               | 20 MB  |
| The files of one import, as sent and again when unpacked  | 500 MB |
| Files in a zip                                            | 10,000 |
| Files chosen one by one                                   | 500    |
| Sent by one person and not yet imported, over all imports | 1 GB   |

Unpacking happens while the import is posted. A large zip in a bucket can take
minutes; a proxy in front of the portal has to wait that long.

JPEG, PNG, GIF, WebP and AVIF are taken. What a file is, is read from its first
bytes and not from its name. SVG is refused, because it can carry scripts.

## Who gets a picture

The page that shows a task gives the browser an address that

- was made for that person, that task and that file, and only works in their
  own session. Passed on to somebody else it shows nothing;
- runs out after 10 to 15 minutes. A page that is still open asks for a new one,
  and gets it if the person may still see the task;
- is checked again at every request by the rules of the task itself: managers,
  reviewers who can open the project, a client of the project once the task is
  finished, and an annotator while they hold the task or once they have handed
  it in. The picture of a practice task is for everybody on the project, but
  never for a client. Giving a task back, leaving the project or
  the organisation ends it at once.

Lists that show the start of a task, such as an annotator's own work, show the
name of the file, as they show an address. So a name should not hold anything an
annotator is not to know. A picture somebody has seen can be saved like any
other; no address changes that.

Pictures are never sent to a language model, and neither are their names.

## Exports

An export holds what the row held: the name of the file, not an address. In COCO
that is `file_name`, in YOLO and Pascal VOC the `image` or `path`. So it fits the
folder the pictures came from. The pictures themselves are not in an export.

## When a file goes

Deleting a batch deletes its pictures too, a moment later in the background,
unless a task of another batch has the same name in its row. A gold copy of a
task counts like any other task. A file that cannot be deleted at that moment is
tried again, at the latest the next day. Uploads nobody imported go after a day.

## Backups

The dumps of the `backup` service hold the database, which knows the names but
not the pictures.

- **A folder**: with the compose setup the service copies them as well. After
  each dump it copies what is new to `files/` next to the dumps and writes a list
  of what belongs to the dump, `labeling-<time>.files`. A picture is stored
  once, however many dumps need it, and its copy goes with the last dump that
  does. A picture of a deleted batch is therefore in the backups for as long as
  the dumps of its time (a week by default). To keep a dump for good, rename the
  dump and its list alike. A restore puts back the pictures that are missing.
- **A bucket** is not copied. Use what the service has for that (versions, or a
  copy to another bucket), and keep deleted objects for at least as long as the
  dumps: a restored dump knows pictures that were deleted since.
- **The files of scheduled exports** (`exports/`) are copied from neither. They
  are made from the database, hold customers' data and are kept only as long as
  their export says; in a backup they would outlive that. After a restore the
  dump knows what the files up to its time have said, so the next "only what is
  new" file tells what came after it again. Files written after the dump are
  still in the storage and on no list: remove them by hand.
- `SESSION_SECRET` signs the addresses. When it changes, open pages have to be
  loaded again and nothing is lost.
