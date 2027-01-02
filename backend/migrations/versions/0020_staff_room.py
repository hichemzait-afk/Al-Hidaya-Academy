"""the staff room, substitute requests, and conversations between colleagues

Revision ID: 0020
Revises: 0019
Create Date: 2027-01-02 20:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = "0020"
down_revision: str | None = "0019"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

KIND = op.f("ck_message_threads_thread_kind")


def upgrade() -> None:
    op.create_table(
        "staff_posts",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("author_id", sa.BigInteger(), nullable=True),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("pinned", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("day", sa.Date(), nullable=True),
        sa.Column("class_id", sa.BigInteger(), nullable=True),
        sa.Column("class_name", sa.String(length=200), nullable=True),
        sa.Column("covered_by", sa.BigInteger(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["author_id"], ["users.id"], name=op.f("fk_staff_posts_author_id_users"), ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["class_id"], ["classes.id"], name=op.f("fk_staff_posts_class_id_classes"), ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["covered_by"], ["users.id"], name=op.f("fk_staff_posts_covered_by_users"), ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_staff_posts")),
        sa.UniqueConstraint("class_id", "day", name=op.f("uq_staff_posts_class_id_day")),
    )
    op.create_table(
        "staff_room_seen",
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("last_post_id", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column("emailed_post_id", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column("summary", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_staff_room_seen_user_id_users"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id", name=op.f("pk_staff_room_seen")),
    )
    op.drop_constraint(KIND, "message_threads", type_="check")
    op.create_check_constraint(KIND, "message_threads", "kind IN ('teacher', 'school', 'colleague')")


def downgrade() -> None:
    op.execute("DELETE FROM message_threads WHERE kind = 'colleague'")
    op.drop_constraint(KIND, "message_threads", type_="check")
    op.create_check_constraint(KIND, "message_threads", "kind IN ('teacher', 'school')")
    op.drop_table("staff_room_seen")
    op.drop_table("staff_posts")
