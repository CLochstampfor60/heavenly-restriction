"""session plan

workout_session.plan: which workout the day was switched to, for that day only: "travel", a weekday
("0" Monday to "6" Sunday), or null for the day's own.

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-04 18:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0011"
down_revision: str | Sequence[str] | None = "0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("workout_session", sa.Column("plan", sa.String(length=10), nullable=True))


def downgrade() -> None:
    op.drop_column("workout_session", "plan")
