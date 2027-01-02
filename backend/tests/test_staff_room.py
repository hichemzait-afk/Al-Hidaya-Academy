"""The staff room, substitutes, and messages between colleagues."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import update

from app.db.session import get_db
from app.models import students_t
from app.models.enums import Period, Role
from app.services.notify.scheduled import run_scheduled
from tests import factories as f

V1 = "/api/v1"
ROOM = f"{V1}/staff-room"
T, M, P = Role.TEACHER, Role.MANAGEMENT, Role.PRINCIPAL


async def room(c):
    return (await c.get(ROOM)).json()


async def alerts(c):
    return (await c.get(f"{V1}/me/alerts")).json()


@pytest.fixture
def at(frozen_clock):
    def move(day, hour):  # the school's time, in winter
        frozen_clock.now = datetime(2027, 1, day, 8, tzinfo=UTC) + timedelta(hours=hour)

    move(2, 9)
    return move


async def test_staff_talk_in_one_room_and_parents_never_see_it(app):
    a, b, boss = await f.create_user(T), await f.create_user(M), await f.create_user(P)
    async with await f.login(app, a) as ca, await f.login(app, b) as cb, await f.login(app, boss) as cp:
        first = (await ca.post(ROOM, json={"body": "Any vowel cards?"})).json()["id"]
        assert [(await alerts(c))["staff_room"] for c in (ca, cb, cp)] == [0, 1, 1]
        got = await room(cb)
        assert got["read_to"] == 0 and [(p["body"], p["mine"]) for p in got["posts"]] == [("Any vowel cards?", False)]
        assert (await alerts(cb))["staff_room"] == 0 and (await room(cb))["read_to"] == first
        await cp.post(ROOM, json={"body": "In the office"})
        assert (await room(ca))["posts"][-1]["author"] == "The Principal"

        # Only the Principal pins; people delete their own, the Principal any.
        assert (await cb.put(f"{ROOM}/{first}/pin", json={"on": True})).status_code == 403
        assert (await cp.put(f"{ROOM}/{first}/pin", json={"on": True})).status_code == 204
        got = await room(cb)
        assert [p["id"] for p in got["pinned"]] == [first] and not got["can_pin"]
        assert not got["posts"][0]["can_remove"] and (await cb.delete(f"{ROOM}/{first}")).status_code == 403
        assert (await cp.delete(f"{ROOM}/{first}")).status_code == 204
        assert (await room(ca))["pinned"] == [] and (await cp.delete(f"{ROOM}/{first}")).status_code == 404
    async with await f.login(app, await f.create_user()) as parent:
        assert (await parent.get(ROOM)).status_code == 403 and (await alerts(parent))["staff_room"] == 0


async def test_older_messages_come_in_pages(app):
    async with await f.login(app, await f.create_user(T)) as c:
        for n in range(53):
            await c.post(ROOM, json={"body": str(n)})
        got = await room(c)
        assert got["more"] and [got["posts"][0]["body"], got["posts"][-1]["body"]] == ["3", "52"]
        older = (await c.get(ROOM, params={"before": got["posts"][0]["id"]})).json()
        assert [p["body"] for p in older["posts"]] == ["0", "1", "2"] and not older["more"]


async def test_a_substitute_is_found(app, at):
    asker, helper, late, boss = [await f.create_user(r) for r in (T, T, T, P)]
    cls, other = await f.create_class(teacher=asker), await f.create_class(teacher=helper)
    ask = {"class_id": cls, "day": "2027-01-24", "body": "Traveling"}
    async with await f.login(app, asker) as ca, await f.login(app, helper) as ch, await f.login(app, late) as cl:
        assert [c["id"] for c in (await room(ca))["classes"]] == [cls]
        url = f"{ROOM}/substitutes"
        assert (await ca.post(url, json=ask | {"class_id": other})).status_code == 404  # not their class
        assert (await ca.post(url, json=ask | {"day": "2027-01-01"})).status_code == 422
        post = (await ca.post(url, json=ask)).json()["id"]
        assert (await ca.post(url, json=ask)).json()["error"]["code"] == "ALREADY_ASKED"
        sent = await f.outbox("substitute_needed")
        assert {m["to_email"] for m in sent} == {helper.email, late.email, boss.email}
        assert sent[0]["params"]["day"] == "Sunday, January 24"

        cover = f"{ROOM}/{post}/cover"
        assert (await ca.put(cover, json={"on": True})).status_code == 422  # their own request
        assert (await room(ch))["posts"][0]["substitute"]["can_cover"]
        assert (await ch.put(cover, json={"on": True})).status_code == 204
        assert (await cl.put(cover, json={"on": True})).json()["error"]["code"] == "ALREADY_COVERED"
        assert (await cl.put(cover, json={"on": False})).status_code == 403
        seen = (await room(cl))["posts"][0]["substitute"]
        assert seen["covered_by"] and not seen["covering"] and not seen["can_cover"] and not seen["can_undo"]
        assert (await ch.put(cover, json={"on": False})).status_code == 204
        assert (await cl.put(cover, json={"on": True})).status_code == 204
        answers = await f.outbox("substitute_answer")
        assert [(m["to_email"], m["params"]["covered"]) for m in answers] == [
            (asker.email, on) for on in (True, False, True)
        ]
        # Taking the request back tells the one who was going to cover.
        assert (await ca.delete(f"{ROOM}/{post}")).status_code == 204
        assert [m["to_email"] for m in await f.outbox("substitute_cancelled")] == [late.email]

        again = (await ca.post(url, json=ask)).json()["id"]
    at(25, 9)
    async with await f.login(app, helper) as ch:
        assert (await room(ch))["posts"][0]["substitute"]["past"]
        r = await ch.put(f"{ROOM}/{again}/cover", json={"on": True})
        assert r.json()["error"]["code"] == "REQUEST_CLOSED"


async def test_one_summary_in_the_evening_for_those_who_havent_looked(app, at):
    writer, away, looked, off, gone = [await f.create_user(r) for r in (T, T, M, P, T)]
    await f.create_user()  # a parent
    async with await f.login(app, off) as c:
        assert (await c.put(f"{V1}/me/staff-summary", json={"on": False})).status_code == 204
        assert not (await room(c))["summary"]
    async with await f.login(app, writer) as cw, await f.login(app, looked) as cl:
        for body in ("One", "Two"):
            await cw.post(ROOM, json={"body": body})
        await room(cl)

        async def sent():
            await run_scheduled()
            return [(m["to_email"], m["params"]["new"]) for m in await f.outbox("staff_room_summary")]

        at(2, 17)
        assert await sent() == []
        at(2, 18)
        first = [(away.email, 2), (gone.email, 2)]
        assert await sent() == first and await sent() == first
        await cw.post(ROOM, json={"body": "Three"})
        at(2, 21)
        assert await sent() == [*first, (looked.email, 1)]  # never two on one day for one person
        at(3, 18)
        assert (await sent())[3:] == [(away.email, 1), (gone.email, 1)]
        at(4, 18)
        assert len(await sent()) == 5  # nothing new


async def test_colleagues_have_one_conversation_the_principal_can_read(app, frozen_clock):
    a, b, office, boss = [await f.create_user(r) for r in (T, T, M, P)]
    parent = await f.create_user()

    async def write(c, to, body="Salam"):
        return await c.post(f"{V1}/messages", json={"kind": "colleague", "teacher_id": to.id, "body": body})

    async with await f.login(app, a) as ca, await f.login(app, b) as cb, await f.login(app, boss) as cp:
        listed = (await ca.get(f"{V1}/messages/recipients")).json()
        assert {(r["id"], r["kind"]) for r in listed} == {(b.id, "colleague"), (office.id, "colleague")}
        thread = (await write(ca, b)).json()["id"]
        assert [m["to_email"] for m in await f.outbox("new_message")] == [b.email]
        assert (await alerts(cb))["messages"] == 1
        assert (await write(cb, a, "Wa alaikum as-salam")).json()["id"] == thread  # the same one, either way round
        mine, theirs = [(await c.get(f"{V1}/messages")).json()[0] for c in (ca, cb)]
        assert mine["subject"] != theirs["subject"] and mine["waiting_since"] is None
        assert len((await ca.get(f"{V1}/messages/{thread}")).json()["messages"]) == 2

        # The Principal reads along. Nobody is timed for it.
        frozen_clock.advance(hours=100)
        seen = (await cp.get(f"{V1}/messages/{thread}")).json()
        assert not seen["can_reply"] and " and " in seen["subject"]
        over = (await cp.get(f"{V1}/messages/oversight")).json()
        assert [t["id"] for t in over["threads"]] == [thread] and over["teachers"] == []

        for who in (a, boss, parent):  # not yourself, the Principal (that's a school question) or a parent
            assert (await write(ca, who)).status_code == 422
        assert (await write(cp, a)).status_code == 422
    for other in (parent, office):
        async with await f.login(app, other) as c:
            assert (await c.get(f"{V1}/messages/{thread}")).status_code == 404
    async with await f.login(app, parent) as c:
        assert (await write(c, a)).status_code == 422
        r = await c.post(f"{V1}/messages", json={"kind": "school", "body": "No subject"})
        assert r.json()["error"]["code"] == "SUBJECT_NEEDED"


async def test_a_teacher_with_a_child_here_still_writes_as_a_parent(app):
    teacher, both = await f.create_user(T), await f.create_user(T)
    cls = await f.create_class(teacher=teacher)
    _, kid = await f.create_child()
    async with get_db().sessionmaker() as session, session.begin():
        await session.execute(update(students_t).where(students_t.c.id == kid).values(family_id=both.id))
    await f.sign_up(both, kid, cls)
    async with await f.login(app, both) as c:
        (one,) = (await c.get(f"{V1}/messages/recipients")).json()
        assert (one["id"], one["kind"]) == (teacher.id, "teacher")


async def test_each_child_is_counted_once(app):
    teacher, boss = await f.create_user(T), await f.create_user(P)
    one = await f.create_class(teacher=teacher)
    two = await f.create_class(period=Period.TWO)
    fam, kid = await f.create_child()
    await f.sign_up(fam, kid, one)
    await f.sign_up(fam, kid, two)
    fam2, kid2 = await f.create_child()
    await f.sign_up(fam2, kid2, two)
    await f.create_child()  # in no class
    async with await f.login(app, boss) as c:

        async def count():
            return (await c.get(f"{V1}/admin/insights")).json()["students"]

        assert await count() == {"approved": 0, "waiting": 2}
        ids = [e["id"] for e in (await c.get(f"{V1}/admin/enrollments", params={"status": "pending"})).json()]
        assert len(ids) == 3
        assert (await c.post(f"{V1}/admin/enrollments/{min(ids)}/approve")).status_code < 300
        assert await count() == {"approved": 1, "waiting": 1}
