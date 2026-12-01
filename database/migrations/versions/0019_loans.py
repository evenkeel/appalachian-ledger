"""Loan terms beside a debt account, and each loan payment split into principal, interest and escrow."""

from alembic import op
import sqlalchemy as sa

revision = "0019_loans"
down_revision = "0018_card_statement_day"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "loan_terms",
        sa.Column("account_id", sa.Integer(), sa.ForeignKey("accounts.id"), primary_key=True),
        sa.Column("loan_kind", sa.String(20), nullable=False),
        sa.Column("apr", sa.String(20), nullable=False),
        sa.Column("payment_minor", sa.BigInteger(), nullable=False),
        sa.Column("escrow_minor", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("original_minor", sa.BigInteger(), nullable=True),
        sa.Column("start_date", sa.String(10), nullable=True),
        sa.Column("term_months", sa.Integer(), nullable=True),
        sa.Column("created_at", sa.String(), nullable=False),
    )
    op.create_table(
        "loan_payments",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("loan_id", sa.Integer(), sa.ForeignKey("accounts.id"), nullable=False, index=True),
        sa.Column("bill_id", sa.Integer(), sa.ForeignKey("recurring_bills.id"), nullable=True),
        sa.Column("due_date", sa.String(10), nullable=True),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("principal_minor", sa.BigInteger(), nullable=False),
        sa.Column("interest_minor", sa.BigInteger(), nullable=False),
        sa.Column("escrow_minor", sa.BigInteger(), nullable=False),
        sa.Column("principal_entry_id", sa.Integer(), sa.ForeignKey("journal_entries.id"), nullable=True),
        sa.Column("interest_entry_id", sa.Integer(), sa.ForeignKey("journal_entries.id"), nullable=True),
        sa.Column("escrow_entry_id", sa.Integer(), sa.ForeignKey("journal_entries.id"), nullable=True),
        sa.Column("created_at", sa.String(), nullable=False),
    )


def downgrade():
    raise RuntimeError("Restore a pre-migration backup to remove loan terms safely.")
