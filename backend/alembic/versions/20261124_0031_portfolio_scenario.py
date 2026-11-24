"""Persist immutable portfolio scenario links."""
import sqlalchemy as sa
from alembic import op

revision = "20261124_0031"
down_revision = "20261009_0030"
branch_labels = None
depends_on = None


def upgrade():
    if not sa.inspect(op.get_bind()).has_table("portfolio_scenario"):
        op.create_table(
            "portfolio_scenario",
            sa.Column("share_id", sa.String(16), primary_key=True),
            sa.Column("payload", sa.Text(), nullable=False),
        )


def downgrade():
    op.drop_table("portfolio_scenario")
