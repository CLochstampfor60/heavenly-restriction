"""travel program

A second kind of program, the travel routine, active beside the gym program: program_version.kind,
how its circuit runs (program_day.circuit), a slot whose exercise changes every round
(program_slot.rotation), the slots kept when short on time (program_slot.short) and whether a
session is short (workout_session.short). Existing versions are gym programs.

Revision ID: 0010
Revises: 0009
Create Date: 2026-12-04 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0010"
down_revision: str | Sequence[str] | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def flag(name: str) -> sa.Column:
    return sa.Column(name, sa.Boolean(), nullable=False, server_default="0")


# Plain ALTER TABLE, not batch: rebuilding program_version or program_day would fire the
# ON DELETE rules of every table that points at them.
def upgrade() -> None:
    op.add_column(
        "program_version",
        sa.Column("kind", sa.String(length=10), nullable=False, server_default="gym"),
    )
    op.add_column("program_day", sa.Column("circuit", sa.JSON(), nullable=True))
    op.add_column("program_slot", sa.Column("rotation", sa.JSON(), nullable=True))
    op.add_column("program_slot", flag("short"))
    op.add_column("workout_session", flag("short"))


def downgrade() -> None:
    # Without `kind`, only one version may be active: the gym program.
    op.execute("UPDATE program_version SET active = 0 WHERE kind = 'travel'")
    op.drop_column("workout_session", "short")
    op.drop_column("program_slot", "short")
    op.drop_column("program_slot", "rotation")
    op.drop_column("program_day", "circuit")
    op.drop_column("program_version", "kind")
