"""Gold answers, and suggestions from a model that runs here."""

from __future__ import annotations

import pandas
import pytest

from labeling_portal import ApiError, Batch, LabelingError, ProjectInfo


@pytest.fixture
def batch(project: ProjectInfo) -> Batch:
    rows = [{"id": f"t{n}", "text": f"text {n}"} for n in range(5)]
    done = project.import_rows([*rows, {"id": "g", "text": "g", "_gold": "positive"}], name="B")
    assert done.batch is not None
    return done.batch


def test_gold(project: ProjectInfo, batch: Batch) -> None:
    answers = [
        {"externalId": "t0", "answer": "positive"},
        {"externalId": "g", "answer": "negative"},
    ]
    tasks = project.set_gold(answers, reason="Checked twice")
    assert [task["outcome"] for task in tasks] == ["made", "edited"]
    frame = pandas.DataFrame({"id": [task["id"] for task in tasks], "answer": ["positive"] * 2})
    again = project.set_gold(frame, reason="Checked again")
    assert [task["outcome"] for task in again] == ["unchanged", "edited"]
    with pytest.raises(ApiError) as caught:
        project.set_gold([{"externalId": "t1", "answer": "blue"}], reason="Wrong")
    [problem] = caught.value.problems
    assert problem.where.startswith("answers.0")


def test_suggestions_in_parts(project: ProjectInfo, batch: Batch) -> None:
    pages = 0
    with batch.paused():
        assert project.batches()[0].paused_at is not None
        for tasks in batch.unsuggested(size=2):
            pages += 1
            done = batch.suggest([{"id": t["id"], "answer": "positive"} for t in tasks])
            assert (done.written, list(done.skipped)) == (len(tasks), [])
    assert pages == 3
    assert project.batches()[0].paused_at is None
    assert list(batch.unsuggested()) == []
    rows = list(batch.results(unfinished=True))
    assert {row["suggestion"]["source"] for row in rows} == {"file"}


def test_a_batch_that_was_paused_stays_so(project: ProjectInfo, batch: Batch) -> None:
    assert batch.pause()
    with batch.paused():
        pass
    assert project.batches()[0].paused_at is not None
    assert batch.resume()
    assert not batch.resume()


def test_it_stays_paused_while_gold_would_stand_out(project: ProjectInfo, batch: Batch) -> None:
    answers = [{"externalId": f"t{n}", "answer": "positive"} for n in range(5)]
    # while it hands out tasks the portal refuses to begin with
    with pytest.raises(ApiError) as caught:
        batch.suggest(answers)
    assert caught.value.status == 409
    with pytest.raises(LabelingError, match="stays paused"), batch.paused():
        assert batch.suggest(answers).gold_without == 1
    assert project.batches()[0].paused_at is not None
    with batch.paused():
        batch.suggest([{"externalId": "g", "answer": "negative"}])
    # it was paused before this block, which leaves it to whoever paused it
    assert project.batches()[0].paused_at is not None


def test_it_stays_paused_when_the_model_fails(project: ProjectInfo, batch: Batch) -> None:
    with pytest.raises(RuntimeError), batch.paused():
        raise RuntimeError("out of memory")
    assert project.batches()[0].paused_at is not None


def test_priority(project: ProjectInfo, batch: Batch) -> None:
    assert batch.set_priority(5)
    assert project.batches()[0].priority == 5
    with pytest.raises(ApiError) as caught:
        batch.set_priority(500)
    assert caught.value.status == 400
