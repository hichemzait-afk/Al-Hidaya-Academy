"""The staff room: one conversation for teachers, management and the Principal, where a teacher can also ask
for a substitute. Messages are gathered in one evening email; a request for a substitute goes out at once."""

from datetime import date, timedelta

from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert

from app.core import clock
from app.core.errors import DomainError, forbidden, not_found
from app.models import classes_t, staff_posts_t, staff_seen_t, users_t
from app.models.enums import ADMIN_ROLES, CAN_TEACH_ROLES
from app.models.user import teacher_label
from app.services.engine.tx import Actor, EngineTx, first_time

SUMMARY_FROM, SUMMARY_UNTIL = 18, 22  # the school's clock
NAME = (users_t.c.first_name, users_t.c.last_name, users_t.c.display_name)
p = staff_posts_t.c


async def _label(tx: EngineTx, user_id: int | None) -> str:
    row = (await tx.session.execute(select(*NAME).where(users_t.c.id == user_id))).first()
    return teacher_label(*row) if row else "A colleague"


def long_day(day: date) -> str:
    return f"{day:%A, %B} {day.day}"


async def _add(tx: EngineTx, actor: Actor, body: str, **more) -> int:
    values = {"author_id": actor.id, "body": body, "created_at": clock.utcnow(), **more}
    return (await tx.session.execute(insert(staff_posts_t).values(**values).returning(p.id))).scalar_one()


async def post(tx: EngineTx, actor: Actor, body: str) -> int:
    return await _add(tx, actor, body)


async def ask_for_substitute(tx: EngineTx, actor: Actor, class_id: int, day: date, note: str) -> int:
    """For a class this person teaches (staff: any class). Every colleague gets an email right away."""
    c = (await tx.session.execute(select(classes_t).where(classes_t.c.id == class_id))).mappings().first()
    if c is None or (actor.role not in ADMIN_ROLES and c["teacher_id"] != actor.id):
        raise not_found("Class")
    today = clock.school_today()
    if not today <= day <= today + timedelta(days=366):
        raise DomainError("DAY_NOT_OPEN", "Choose today or a later day.", status_code=422)
    asked = await tx.session.execute(select(p.id).where(p.class_id == class_id, p.day == day))
    if asked.first():
        raise DomainError("ALREADY_ASKED", "Someone already asked for a substitute for this class on that day.")
    name = f"{c['name']}, {c['period'].label}"
    post_id = await _add(tx, actor, note, class_id=class_id, class_name=name, day=day)
    sender = await _label(tx, actor.id)
    stmt = select(users_t.c.email, users_t.c.first_name).where(
        users_t.c.role.in_(CAN_TEACH_ROLES), users_t.c.is_active.is_(True), users_t.c.id != actor.id
    )
    for r in await tx.session.execute(stmt):
        params = {"class_name": name, "day": long_day(day), "sender": sender, "body": note}
        tx.email(r.email, "substitute_needed", first_name=r.first_name, **params)
    tx.audit(actor, "staff_room.substitute_asked", "staff_post", post_id, class_id=class_id, day=day.isoformat())
    return post_id


async def _get(tx: EngineTx, post_id: int) -> dict:
    row = (await tx.session.execute(select(staff_posts_t).where(p.id == post_id))).mappings().first()
    if row is None:
        raise not_found("Message")
    return dict(row)


async def cover(tx: EngineTx, actor: Actor, post_id: int, on: bool) -> None:
    """ "I can cover", or taking that back. The one who asked hears about it either way."""
    row = await _get(tx, post_id)
    if row["day"] is None or row["day"] < clock.school_today():
        raise DomainError("REQUEST_CLOSED", "This request is no longer open.")
    if on:
        if row["author_id"] == actor.id:
            raise DomainError("OWN_REQUEST", "This is your own request. A colleague can cover it.", status_code=422)
        if row["covered_by"] == actor.id:
            return
        if row["covered_by"]:
            raise DomainError("ALREADY_COVERED", "A colleague is already covering this class. Thank you!")
    elif row["covered_by"] is None:
        return
    elif row["covered_by"] != actor.id and not actor.is_principal:
        raise forbidden("Only the person covering, or the Principal, can change this.")
    await tx.session.execute(update(staff_posts_t).where(p.id == post_id).values(covered_by=actor.id if on else None))
    who = await _label(tx, actor.id if on else row["covered_by"])
    if row["author_id"] != actor.id:
        stmt = select(users_t.c.email, users_t.c.first_name).where(
            users_t.c.id == row["author_id"], users_t.c.is_active.is_(True)
        )
        for r in await tx.session.execute(stmt):
            params = {"class_name": row["class_name"], "day": long_day(row["day"]), "sender": who, "covered": on}
            tx.email(r.email, "substitute_answer", first_name=r.first_name, **params)
    tx.audit(actor, "staff_room.covered" if on else "staff_room.uncovered", "staff_post", post_id)


async def pin(tx: EngineTx, actor: Actor, post_id: int, on: bool) -> None:
    await _get(tx, post_id)
    await tx.session.execute(update(staff_posts_t).where(p.id == post_id).values(pinned=on))
    tx.audit(actor, "staff_room.pinned" if on else "staff_room.unpinned", "staff_post", post_id)


async def remove(tx: EngineTx, actor: Actor, post_id: int) -> None:
    """Your own message; the Principal can remove any. Whoever was going to cover the class hears about it."""
    row = await _get(tx, post_id)
    if row["author_id"] != actor.id and not actor.is_principal:
        raise forbidden("You can delete your own messages.")
    if row["covered_by"] not in (None, actor.id) and row["day"] >= clock.school_today():
        stmt = select(users_t.c.email, users_t.c.first_name).where(
            users_t.c.id == row["covered_by"], users_t.c.is_active.is_(True)
        )
        for r in await tx.session.execute(stmt):
            params = {"class_name": row["class_name"], "day": long_day(row["day"])}
            tx.email(r.email, "substitute_cancelled", first_name=r.first_name, **params)
    await tx.session.execute(delete(staff_posts_t).where(p.id == post_id))
    tx.audit(actor, "staff_room.removed", "staff_post", post_id, own=row["author_id"] == actor.id)


async def _seen(session, user_id: int, **values) -> None:
    stmt = pg_insert(staff_seen_t).values(user_id=user_id, **values)
    await session.execute(stmt.on_conflict_do_update(index_elements=["user_id"], set_=values))


async def mark_seen(session, user_id: int, post_id: int) -> None:
    await _seen(session, user_id, last_post_id=post_id)


async def set_summary(tx: EngineTx, actor: Actor, on: bool) -> None:
    await _seen(tx.session, actor.id, summary=on)


async def email_summary(tx: EngineTx) -> int:
    """In the evening: what was written since each person last looked. Nothing new, no email. Requests for a
    substitute aren't repeated, as they were emailed at once."""
    now = clock.school_now()
    if not SUMMARY_FROM <= now.hour < SUMMARY_UNTIL:
        return 0
    newest = await tx.session.scalar(select(func.max(p.id)).where(p.day.is_(None)))
    if newest is None:
        return 0
    u, s = users_t.c, staff_seen_t.c
    seen_to = func.greatest(func.coalesce(s.last_post_id, 0), func.coalesce(s.emailed_post_id, 0))
    people = await tx.session.execute(
        select(u.id, u.email, u.first_name, seen_to.label("seen_to"))
        .outerjoin(staff_seen_t, s.user_id == u.id)
        .where(u.role.in_(CAN_TEACH_ROLES), u.is_active.is_(True), func.coalesce(s.summary, True), seen_to < newest)
        .order_by(u.id)
    )
    sent = 0
    for person in people.all():
        posts = await tx.session.execute(
            select(p.body, *NAME)
            .outerjoin(users_t, u.id == p.author_id)
            .where(p.id > person.seen_to, p.day.is_(None), p.author_id.is_distinct_from(person.id))
            .order_by(p.id)
        )
        lines = [
            {"sender": teacher_label(r.first_name, r.last_name, r.display_name) if r.first_name else "Former member"}
            | {"body": r.body}
            for r in posts
        ]
        if not lines or not await first_time(tx, f"staff-room:{person.id}:{now.date()}"):
            continue
        await _seen(tx.session, person.id, emailed_post_id=newest)
        tx.email(person.email, "staff_room_summary", first_name=person.first_name, posts=lines[-10:], new=len(lines))
        sent += 1
    return sent
