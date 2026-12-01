"""The day a credit card's statement closes, which decides what each due date asks for."""

from alembic import op
import sqlalchemy as sa

revision = "0018_card_statement_day"
down_revision = "0017_income_sources"
branch_labels = None
depends_on = None


def upgrade():
    # Added empty; a card without it is read as closing 21 days before its due date.
    op.add_column("card_terms", sa.Column("statement_day", sa.Integer(), nullable=True))


def downgrade():
    raise RuntimeError("Restore a pre-migration backup to remove the statement day safely.")
