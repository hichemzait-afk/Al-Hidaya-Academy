from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import clock
from app.models import User, classes_t, staff_posts_t, staff_seen_t, users_t
from app.models.enums import ADMIN_ROLES, CAN_TEACH_ROLES, Role
from app.models.user import teacher_label
from app.services.engine.staff_room import mark_seen

PAGE = 50
p = staff_posts_t.c


async def _posts(session: AsyncSession, user: User, *where, limit: int | None = None) -> list[dict]:
    """Oldest first; the newest `limit` of them."""
    author, sub = users_t.alias("author"), users_t.alias("sub")
    stmt = (
        select(staff_posts_t, author.c.role.label("a_role"))
        .add_columns(author.c.first_name.label("a_first"), author.c.last_name.label("a_last"))
        .add_columns(author.c.display_name.label("a_display"))
        .add_columns(sub.c.first_name.label("s_first"), sub.c.last_name.label("s_last"))
        .add_columns(sub.c.display_name.label("s_display"))
        .outerjoin(author, author.c.id == p.author_id)
        .outerjoin(sub, sub.c.id == p.covered_by)
        .where(*where)
        .order_by(p.id.desc())
        .limit(limit)
    )
    today, principal = clock.school_today(), user.role == Role.PRINCIPAL
    out = []
    for r in (await session.execute(stmt)).mappings():
        mine, open_day = r["author_id"] == user.id, r["day"] is not None and r["day"] >= today
        substitute = None
        if r["day"] is not None:
            covering = r["covered_by"] == user.id
            substitute = {
                "day": r["day"],
                "class_name": r["class_name"],
                "covered_by": teacher_label(r["s_first"], r["s_last"], r["s_display"]) if r["covered_by"] else None,
                "covering": covering,
                "can_cover": open_day and not mine and r["covered_by"] is None,
                "can_undo": open_day and r["covered_by"] is not None and (covering or principal),
                "past": not open_day,
            }
        name = teacher_label(r["a_first"], r["a_last"], r["a_display"]) if r["author_id"] else "Former member"
        out.append(
            {
                **{k: r[k] for k in ("id", "body", "pinned", "created_at")},
                "author": "The Principal" if r["a_role"] == Role.PRINCIPAL else name,
                "mine": mine,
                "substitute": substitute,
                "can_remove": mine or principal,
            }
        )
    return out[::-1]


async def _read_to(session: AsyncSession, user_id: int):
    s = staff_seen_t.c
    return (await session.execute(select(s.last_post_id, s.summary).where(s.user_id == user_id))).first()


async def room(session: AsyncSession, user: User, before: int | None) -> dict:
    """The latest messages, or the ones before a given one. Opening the latest marks them read."""
    older = [p.id < before] if before else []
    posts = await _posts(session, user, *older, limit=PAGE + 1)
    seen = await _read_to(session, user.id)
    read_to = seen.last_post_id if seen else 0
    if before is None and posts and posts[-1]["id"] > read_to:
        await mark_seen(session, user.id, posts[-1]["id"])
        await session.commit()
    c = classes_t.c
    classes = select(c.id, c.name, c.period).order_by(c.period, c.sort_order, c.id)
    if user.role not in ADMIN_ROLES:
        classes = classes.where(c.teacher_id == user.id)
    return {
        "posts": posts[-PAGE:],
        "more": len(posts) > PAGE,
        "pinned": await _posts(session, user, p.pinned.is_(True)),
        "read_to": read_to,
        "summary": seen.summary if seen else True,
        "can_pin": user.role == Role.PRINCIPAL,
        "classes": [dict(r) for r in (await session.execute(classes)).mappings()],
    }


async def unread(session: AsyncSession, user: User) -> int:
    if user.role not in CAN_TEACH_ROLES:
        return 0
    seen = await _read_to(session, user.id)
    stmt = select(func.count()).where(p.id > (seen.last_post_id if seen else 0), p.author_id.is_distinct_from(user.id))
    return await session.scalar(stmt) or 0
