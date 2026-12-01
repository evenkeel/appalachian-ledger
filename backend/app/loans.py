"""Loans: the terms beside a debt account, and payments split the way a lender splits them.

A payment's interest (and a mortgage's escrow) is spending. Its principal is money moved
into the loan, which lowers what is owed. Each part is its own journal entry, so the loan's
balance always comes from the journal and nothing is edited in place. The split is worked
out from the balance and the rate; a lender's statement figures, when typed, win.
"""

import calendar
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field, field_validator
from sqlalchemy import select

from . import accounting as ledger
from . import recurring
from .auth import authenticate
from .db import get_db
from .models import Account, BillOccurrence, Category, LoanPayment, LoanTerms, RecurringBill
from .money import decimal, original, to_minor
from .schemas import RecurringBillInput, StrictModel, TransactionInput

router = APIRouter(prefix="/api", dependencies=[Depends(authenticate)])

LOAN_KINDS = ("car", "student", "mortgage", "personal", "other")
# The longest schedule worked out: a hundred years of monthly payments.
MAX_MONTHS = 1200
INTEREST_CATEGORY = "Interest"
ESCROW_CATEGORY = "Housing"


# ---------- Arithmetic ----------


def monthly_interest(owed, apr):
    """One month of interest on what is owed, in cents, rounded half up as lenders do."""
    if owed <= 0:
        return 0
    return int((Decimal(owed) * decimal(apr) / Decimal(1200)).quantize(Decimal(1), rounding=ROUND_HALF_UP))


def add_months(day, months):
    index = day.year * 12 + day.month - 1 + months
    year, month = divmod(index, 12)
    month += 1
    return date(year, month, min(day.day, calendar.monthrange(year, month)[1]))


def projection(owed, apr, payment, first_due):
    """Months left, the payoff date and the interest still to pay, if the payment stays the same."""
    if owed <= 0:
        return {"months_left": 0, "payoff_date": None, "interest_left": "0.00", "never": False}
    balance, interest_total = owed, 0
    for month in range(1, MAX_MONTHS + 1):
        interest = monthly_interest(balance, apr)
        if payment <= interest:
            # The payment does not cover the interest, so the balance never falls.
            return {"months_left": None, "payoff_date": None, "interest_left": None, "never": True}
        interest_total += interest
        balance -= min(payment - interest, balance)
        if balance == 0:
            payoff = add_months(date.fromisoformat(first_due), month - 1) if first_due else None
            return {
                "months_left": month,
                "payoff_date": str(payoff) if payoff else None,
                "interest_left": original(interest_total, "USD"),
                "never": False,
            }
    return {"months_left": None, "payoff_date": None, "interest_left": None, "never": True}


def split(db, loan, terms, day, amount, interest=None, escrow=None):
    """How a payment of `amount` cents on `day` divides into principal, interest and escrow."""
    owed = -ledger.balance(db, loan.id, day)
    escrow = terms.escrow_minor if escrow is None else escrow
    escrow = min(escrow, amount)
    interest = monthly_interest(owed, terms.apr) if interest is None else interest
    interest = min(interest, amount - escrow)
    principal = amount - escrow - interest
    if principal > max(owed, 0):
        raise ValueError(
            f"That pays {original(principal, 'USD')} toward {loan.name}, more than the "
            f"{original(max(owed, 0), 'USD')} still owed. Lower the amount."
        )
    return {"owed": owed, "principal": principal, "interest": interest, "escrow": escrow}


# ---------- Records ----------


def loan_account(db, id):
    acc = db.get(Account, id)
    if not acc or acc.internal:
        raise HTTPException(404, "Loan not found")
    if acc.role != "liability" or acc.kind == "credit_card":
        raise ValueError("Loan terms apply to loans and mortgages, not cards or savings")
    if acc.currency != "USD":
        raise ValueError("Loans are kept in dollars")
    return acc


def category(db, name):
    """An expense category by name, made if this ledger does not have it yet."""
    found = db.scalar(select(Category).where(Category.name == name))
    if found and found.kind == "expense":
        return found
    if found:
        raise ValueError(f"A category named {name} already exists for income")
    made = Category(name=name, kind="expense", spending_type="fixed")
    db.add(made)
    db.flush()
    return made


def loan_bill(db, loan_id):
    return db.scalar(
        select(RecurringBill)
        .where(RecurringBill.pays_account_id == loan_id, RecurringBill.archived.is_(False))
        .order_by(RecurringBill.id)
    )


def pay(db, loan, terms, source, day, amount, bill=None, due_date=None, interest=None, escrow=None):
    """Record one payment as up to three entries and keep them together. Returns the first entry."""
    if day > date.today():
        raise ValueError("Record payments on today or an earlier date")
    if source.currency != loan.currency:
        raise ValueError("The loan and the account paying it must use the same currency")
    parts = split(db, loan, terms, day, amount, interest, escrow)
    entries = {}
    if parts["principal"]:
        entries["principal"] = ledger.create_transaction(
            db,
            TransactionInput(
                date=day,
                kind="transfer",
                account_id=source.id,
                destination_id=loan.id,
                amount=original(parts["principal"], "USD"),
                description=f"{loan.name} principal",
            ),
        )
    for part, name in (("interest", INTEREST_CATEGORY), ("escrow", ESCROW_CATEGORY)):
        if parts[part]:
            entries[part] = ledger.create_transaction(
                db,
                TransactionInput(
                    date=day,
                    kind="expense",
                    account_id=source.id,
                    category_id=category(db, name).id,
                    amount=original(parts[part], "USD"),
                    description=f"{loan.name} {part}",
                ),
            )
    if not entries:
        raise ValueError("A payment must be more than zero")
    db.add(
        LoanPayment(
            loan_id=loan.id,
            bill_id=bill.id if bill else None,
            due_date=due_date,
            date=str(day),
            principal_minor=parts["principal"],
            interest_minor=parts["interest"],
            escrow_minor=parts["escrow"],
            principal_entry_id=entries["principal"].id if "principal" in entries else None,
            interest_entry_id=entries["interest"].id if "interest" in entries else None,
            escrow_entry_id=entries["escrow"].id if "escrow" in entries else None,
        )
    )
    if bill and -ledger.balance(db, loan.id) <= 0:
        # Paid in full: the bill is destroyed for good, as paying a debt off does.
        from .dashboard import destroy_bill

        db.flush()
        destroy_bill(db, bill)
    ledger.audit(
        db,
        "loan.payment",
        loan.id,
        {part: original(parts[part], "USD") for part in ("principal", "interest", "escrow")} | {"date": str(day)},
    )
    return next(iter(entries.values()))


def terms_for_bill(db, bill):
    """The loan a bill pays and its terms, when the bill pays a loan that has terms."""
    if not bill.pays_account_id:
        return None
    terms = db.get(LoanTerms, bill.pays_account_id)
    return (db.get(Account, bill.pays_account_id), terms) if terms else None


def active_entry(db, entry_id):
    from .models import JournalEntry

    if entry_id is None:
        return False
    entry = db.get(JournalEntry, entry_id)
    if not entry or entry.status != "posted":
        return False
    return db.scalar(select(JournalEntry.id).where(JournalEntry.reverses_id == entry_id)) is None


def loan_dict(db, acc, today):
    terms = db.get(LoanTerms, acc.id)
    owed = -ledger.balance(db, acc.id, today)
    bill = loan_bill(db, acc.id)
    source = db.get(Account, bill.account_id) if bill else None
    payments = [
        payment
        for payment in db.scalars(
            select(LoanPayment)
            .where(LoanPayment.loan_id == acc.id)
            .order_by(LoanPayment.date.desc(), LoanPayment.id.desc())
        )
        # A payment removed from Transactions no longer counts here.
        if any(
            active_entry(db, entry_id)
            for entry_id in (payment.principal_entry_id, payment.interest_entry_id, payment.escrow_entry_id)
        )
    ]
    result = {
        "account_id": acc.id,
        "name": acc.name,
        "kind": acc.kind,
        "currency": acc.currency,
        "owed": original(owed, acc.currency),
        "terms": None,
        "bill": None,
        "projection": None,
        "next_split": None,
        "paid_interest": original(sum(p.interest_minor for p in payments), "USD"),
        "paid_principal": original(sum(p.principal_minor for p in payments), "USD"),
        "payments": [
            {
                "date": p.date,
                "principal": original(p.principal_minor, "USD"),
                "interest": original(p.interest_minor, "USD"),
                "escrow": original(p.escrow_minor, "USD"),
            }
            for p in payments[:12]
        ],
    }
    if bill:
        result["bill"] = {
            "id": bill.id,
            "description": bill.description,
            "amount": bill.amount,
            "next_due": bill.next_due,
            "account_id": bill.account_id,
            "account": source.name,
        }
    if terms:
        result["terms"] = {
            "loan_kind": terms.loan_kind,
            "apr": terms.apr,
            "payment": original(terms.payment_minor, "USD"),
            "escrow": original(terms.escrow_minor, "USD"),
            "original_amount": None if terms.original_minor is None else original(terms.original_minor, "USD"),
            "start_date": terms.start_date,
            "term_months": terms.term_months,
        }
        result["projection"] = projection(owed, terms.apr, terms.payment_minor, bill.next_due if bill else None)
        interest = monthly_interest(owed, terms.apr)
        principal = max(0, min(terms.payment_minor - interest, owed))
        result["next_split"] = {
            "interest": original(min(interest, terms.payment_minor), "USD"),
            "principal": original(principal, "USD"),
            "escrow": original(terms.escrow_minor, "USD"),
        }
    return result


# ---------- Endpoints ----------


class LoanTermsInput(StrictModel):
    loan_kind: Literal[LOAN_KINDS] = "other"
    apr: str = Field(min_length=1, max_length=20)
    payment: str = Field(min_length=1, max_length=40)
    escrow: str = "0"
    original_amount: str | None = Field(default=None, max_length=40)
    start_date: date | None = None
    term_months: int | None = Field(default=None, ge=1, le=MAX_MONTHS)
    # The account the payment leaves from, and the day the next one is due.
    paid_from: int
    next_due: date
    # A bill already set up for this loan, to take over instead of making a second one.
    bill_id: int | None = None

    @field_validator("apr")
    @classmethod
    def valid_rate(cls, value):
        rate = decimal(value.strip().rstrip("%"))
        if rate < 0 or rate >= 100:
            raise ValueError("Enter the yearly rate as a percent, like 6.75")
        return str(rate)


class NewLoanInput(LoanTermsInput):
    name: str = Field(min_length=1, max_length=120)
    owed: str = Field(min_length=1, max_length=40)


class LoanPaymentInput(StrictModel):
    date: date
    amount: str = Field(min_length=1, max_length=40)
    # From the lender's statement; left out, they are worked out.
    interest: str | None = Field(default=None, max_length=40)
    escrow: str | None = Field(default=None, max_length=40)


def cents(value, label):
    amount = to_minor(value, "USD")
    if amount < 0:
        raise ValueError(f"{label} cannot be negative")
    return amount


def save_terms(db, acc, data):
    source = ledger.account(db, data.paid_from)
    if source.role != "asset" and source.kind != "credit_card":
        raise ValueError("Choose the account the payment leaves from")
    if source.currency != acc.currency:
        raise ValueError("Pay a dollar loan from a dollar account")
    payment = cents(data.payment, "The payment")
    if payment <= 0:
        raise ValueError("Enter the monthly payment")
    escrow = cents(data.escrow or "0", "Escrow")
    terms = db.get(LoanTerms, acc.id) or LoanTerms(account_id=acc.id)
    terms.loan_kind, terms.apr = data.loan_kind, data.apr
    terms.payment_minor, terms.escrow_minor = payment, escrow
    terms.original_minor = None if not data.original_amount else cents(data.original_amount, "The original amount")
    terms.start_date = str(data.start_date) if data.start_date else None
    terms.term_months = data.term_months
    db.add(terms)
    # The loan keeps its own monthly bill, so paying the bill pays the loan.
    bill = recurring.get_bill(db, data.bill_id) if data.bill_id else loan_bill(db, acc.id)
    if bill and bill.pays_account_id not in (None, acc.id):
        raise ValueError("That bill already pays another debt")
    saved = recurring.save(
        db,
        RecurringBillInput(
            transaction=TransactionInput(
                date=data.next_due,
                kind="expense",
                account_id=source.id,
                category_id=category(db, INTEREST_CATEGORY).id,
                amount=original(payment + escrow, "USD"),
                description=bill.description if bill else f"{acc.name} payment",
                notes=bill.notes if bill else "",
            ),
            frequency="monthly",
        ),
        bill,
    )
    bill = db.get(RecurringBill, saved["id"])
    bill.pays_account_id = acc.id
    ledger.audit(db, "loan.terms", acc.id, {"apr": data.apr, "payment": original(payment, "USD"), "bill_id": bill.id})


@router.get("/loans")
def loans(db=Depends(get_db, scope="function")):
    today = date.today()
    accounts = db.scalars(
        select(Account)
        .where(
            Account.internal.is_(False),
            Account.archived.is_(False),
            Account.role == "liability",
            Account.kind != "credit_card",
            Account.currency == "USD",
        )
        .order_by(Account.id)
    )
    return [loan_dict(db, acc, today) for acc in accounts]


@router.post("/loans")
def add_loan(data: NewLoanInput, db=Depends(get_db, scope="function")):
    from .schemas import AccountInput

    owed = cents(data.owed, "What is owed")
    acc = ledger.create_account(
        db,
        AccountInput(
            name=data.name,
            kind="mortgage" if data.loan_kind == "mortgage" else "loan",
            currency="USD",
            opening_balance=original(owed, "USD"),
            date=date.today(),
        ),
    )
    save_terms(db, acc, data)
    return loan_dict(db, acc, date.today())


@router.put("/loans/{id}")
def set_loan_terms(id: int, data: LoanTermsInput, db=Depends(get_db, scope="function")):
    acc = loan_account(db, id)
    save_terms(db, acc, data)
    return loan_dict(db, acc, date.today())


@router.get("/loans/{id}/split")
def preview_split(id: int, amount: str, day: date | None = None, db=Depends(get_db, scope="function")):
    acc = loan_account(db, id)
    terms = db.get(LoanTerms, acc.id)
    if not terms:
        raise ValueError("Add this loan's terms first")
    parts = split(db, acc, terms, day or date.today(), cents(amount, "The payment"))
    return {key: original(value, "USD") for key, value in parts.items()}


@router.post("/loans/{id}/payments")
def record_payment(id: int, data: LoanPaymentInput, db=Depends(get_db, scope="function")):
    """Pay the loan's next bill, split into principal, interest and escrow."""
    acc = loan_account(db, id)
    terms = db.get(LoanTerms, acc.id)
    if not terms:
        raise ValueError("Add this loan's terms first")
    bill = loan_bill(db, acc.id)
    if not bill:
        raise ValueError("This loan has no monthly payment set up")
    overrides = {
        "interest": None if data.interest in (None, "") else cents(data.interest, "Interest"),
        "escrow": None if data.escrow in (None, "") else cents(data.escrow, "Escrow"),
    }
    entry = pay(
        db,
        acc,
        terms,
        ledger.account(db, bill.account_id),
        data.date,
        cents(data.amount, "The payment"),
        bill,
        bill.next_due,
        **overrides,
    )
    db.add(BillOccurrence(bill_id=bill.id, due_date=bill.next_due, entry_id=entry.id))
    if not bill.archived:
        bill.next_due = recurring.advance(bill)
    return loan_dict(db, acc, date.today())
