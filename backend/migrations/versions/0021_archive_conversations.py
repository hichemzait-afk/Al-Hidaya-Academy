"""archive a conversation in your own list

Revision ID: 0021
Revises: 0020
Create Date: 2027-01-02 21:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = "0021"
down_revision: str | None = "0020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("thread_reads", sa.Column("archived_to", sa.BigInteger(), nullable=True))


def downgrade() -> None:
    op.drop_column("thread_reads", "archived_to")
