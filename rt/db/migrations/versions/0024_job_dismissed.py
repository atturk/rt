"""Flag dismissed su jobs per chiudere gli avvisi di job falliti senza toglierli dalla cronologia."""
from alembic import op
import sqlalchemy as sa

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "jobs",
        sa.Column("dismissed", sa.Boolean(), nullable=False, server_default=sa.text("0")),
    )


def downgrade():
    op.drop_column("jobs", "dismissed")
