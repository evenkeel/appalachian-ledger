from datetime import date
from decimal import Decimal

from conftest import new_account, post

from app.loans import monthly_interest, projection

TODAY = str(date.today())


def loan_terms(checking, **extra):
    return {
        "loan_kind": "car",
        "apr": "6%",
        "payment": "300.00",
        "paid_from": checking,
        "next_due": TODAY,
        **extra,
    }


def by_name(owner, name):
    return next(loan for loan in owner.get("/api/loans").json() if loan["name"] == name)


def test_interest_is_one_month_of_the_rate_rounded_half_up():
    assert monthly_interest(1_000_000, "6") == 5000
    assert monthly_interest(123_457, "6.75") == 694  # 694.45...
    assert monthly_interest(100, "6") == 1  # 0.5 rounds up
    assert monthly_interest(0, "6") == 0


def test_projection_counts_months_and_interest_and_says_when_it_never_ends():
    # $1,000 at 12% paid $100 a month: ten full payments and a last small one.
    result = projection(100_000, "12", 10_000, "2027-01-15")
    assert result["months_left"] == 11
    assert result["payoff_date"] == "2027-11-15"
    assert result["never"] is False
    assert projection(100_000, "12", 1_000, None)["never"] is True


def test_a_new_loan_makes_the_debt_its_terms_and_one_linked_monthly_bill(owner):
    checking = new_account(owner, amount="5000")
    loan = post(owner, "/loans", loan_terms(checking, name="Electrical work loan", owed="10000", escrow="0"))
    assert Decimal(loan["owed"]) == Decimal("10000")
    assert loan["terms"]["apr"] == "6"
    assert loan["bill"]["amount"] == "300.00" and loan["bill"]["next_due"] == TODAY
    assert loan["next_split"] == {"interest": "50.00", "principal": "250.00", "escrow": "0.00"}
    bills = owner.get("/api/recurring-bills").json()
    assert [(bill["description"], bill["pays_account_id"], bill["category"]) for bill in bills] == [
        ("Electrical work loan payment", loan["account_id"], "Interest")
    ]


def test_paying_the_bill_lowers_the_loan_by_the_principal_and_spends_only_the_interest(owner):
    checking = new_account(owner, amount="5000")
    loan = post(owner, "/loans", loan_terms(checking, name="Gooding loan", owed="10000"))
    bill = loan["bill"]
    paid = owner.post(
        f"/api/recurring-bills/{bill['id']}/record",
        json={"due_date": bill["next_due"], "date": TODAY, "amount": "300.00"},
    )
    assert paid.status_code == 200, paid.text
    after = by_name(owner, "Gooding loan")
    assert Decimal(after["owed"]) == Decimal("9750")
    assert (after["paid_interest"], after["paid_principal"]) == ("50.00", "250.00")
    assert after["bill"]["next_due"] > TODAY
    entries = owner.get("/api/transactions").json()
    spent = [(e["description"], e["amount"], e["category"]) for e in entries if e["kind"] == "expense"]
    moved = [(e["description"], e["amount"]) for e in entries if e["kind"] == "transfer"]
    assert spent == [("Gooding loan interest", "50.00", "Interest")]
    assert moved == [("Gooding loan principal", "250.00")]
    checking_now = next(a for a in owner.get("/api/accounts").json() if a["id"] == checking)
    assert Decimal(checking_now["balance"]) == Decimal("4700")


def test_terms_go_on_a_loan_already_kept_and_take_over_its_existing_bill(owner):
    checking = new_account(owner, amount="5000")
    debt = new_account(owner, name="Gooding loan", amount="8000", kind="loan")
    old = post(
        owner,
        "/recurring-bills",
        {
            "transaction": {
                "kind": "expense",
                "account_id": checking,
                "category_id": next(c["id"] for c in owner.get("/api/categories").json() if c["kind"] == "expense"),
                "description": "Gooding",
                "amount": "250.00",
                "date": TODAY,
            },
            "frequency": "monthly",
        },
    )
    saved = owner.put(f"/api/loans/{debt}", json=loan_terms(checking, payment="275.00", bill_id=old["id"]))
    assert saved.status_code == 200, saved.text
    bills = owner.get("/api/recurring-bills").json()
    assert len(bills) == 1
    assert (bills[0]["id"], bills[0]["amount"], bills[0]["pays_account_id"]) == (old["id"], "275.00", debt)


def test_a_lenders_statement_figures_win_over_the_worked_out_split(owner):
    checking = new_account(owner, amount="5000")
    loan = post(owner, "/loans", loan_terms(checking, name="House", loan_kind="mortgage", owed="10000", escrow="100"))
    assert loan["kind"] == "mortgage" and loan["bill"]["amount"] == "400.00"
    paid = owner.post(
        f"/api/loans/{loan['account_id']}/payments",
        json={"date": TODAY, "amount": "400.00", "interest": "48.12", "escrow": "100.00"},
    )
    assert paid.status_code == 200, paid.text
    assert paid.json()["payments"][0] == {
        "date": TODAY,
        "principal": "251.88",
        "interest": "48.12",
        "escrow": "100.00",
        "extra": False,
    }
    assert Decimal(paid.json()["owed"]) == Decimal("9748.12")


def test_paying_more_than_is_owed_is_refused_and_nothing_is_posted(owner):
    checking = new_account(owner, amount="5000")
    loan = post(owner, "/loans", loan_terms(checking, name="Small", owed="100"))
    refused = owner.post(f"/api/loans/{loan['account_id']}/payments", json={"date": TODAY, "amount": "300.00"})
    assert refused.status_code in (400, 422)
    assert "still owed" in refused.text
    assert owner.get("/api/transactions").json() == []


def test_the_last_payment_clears_the_loan_and_destroys_its_bill(owner):
    checking = new_account(owner, amount="5000")
    loan = post(owner, "/loans", loan_terms(checking, name="Small", owed="100", apr="0"))
    paid = owner.post(f"/api/loans/{loan['account_id']}/payments", json={"date": TODAY, "amount": "100.00"})
    assert paid.status_code == 200, paid.text
    assert Decimal(paid.json()["owed"]) == 0
    assert owner.get("/api/recurring-bills").json() == []
    assert [bill["name"] for bill in owner.get("/api/recurring-bills/destroyed").json()] == ["Small payment"]


def test_cards_and_savings_cannot_get_loan_terms(owner):
    checking = new_account(owner)
    card = new_account(owner, name="Card", kind="credit_card", amount="0")
    assert owner.put(f"/api/loans/{card}", json=loan_terms(checking)).status_code in (400, 422)
    assert owner.put(f"/api/loans/{checking}", json=loan_terms(checking)).status_code in (400, 422)
    assert [loan["name"] for loan in owner.get("/api/loans").json()] == []


def test_schedule_rows_add_up_to_what_is_owed_and_end_at_zero():
    from app.loans import schedule

    rows, never = schedule(100_000, "12", 10_000, "2027-01-31")
    assert never is False and len(rows) == 11
    assert sum(row["principal"] for row in rows) == 100_000
    assert rows[-1]["balance"] == 0
    assert [row["date"] for row in rows[:3]] == ["2027-01-31", "2027-02-28", "2027-03-31"]
    assert rows[0]["interest"] == 1000 and rows[0]["paid"] == 10_000


def test_payoff_shows_how_much_sooner_and_how_much_interest_an_extra_payment_saves(owner):
    checking = new_account(owner, amount="5000")
    loan = post(owner, "/loans", loan_terms(checking, name="Gooding loan", owed="10000"))
    base = owner.get(f"/api/loans/{loan['account_id']}/payoff").json()
    assert base["with_extra"] is None and base["months_sooner"] is None
    assert base["base"]["months_left"] == len(base["schedule"]) == len(base["base"]["balances"])
    assert base["schedule"][-1]["balance"] == "0.00"
    more = owner.get(f"/api/loans/{loan['account_id']}/payoff", params={"extra": "100"}).json()
    assert more["extra"] == "100.00"
    assert more["with_extra"]["months_left"] < base["base"]["months_left"]
    assert more["months_sooner"] == base["base"]["months_left"] - more["with_extra"]["months_left"]
    saved = Decimal(base["base"]["interest_left"]) - Decimal(more["with_extra"]["interest_left"])
    assert Decimal(more["interest_saved"]) == saved > 0
    assert more["schedule"][0]["paid"] == "400.00"


def test_payoff_never_ends_when_the_payment_does_not_cover_the_interest(owner):
    checking = new_account(owner, amount="5000")
    loan = post(owner, "/loans", loan_terms(checking, name="Deep", owed="100000", apr="12", payment="900"))
    stuck = owner.get(f"/api/loans/{loan['account_id']}/payoff").json()
    assert stuck["base"]["never"] is True and stuck["interest_saved"] is None
    fixed = owner.get(f"/api/loans/{loan['account_id']}/payoff", params={"extra": "200"}).json()
    assert fixed["with_extra"]["never"] is False and fixed["interest_saved"] is None


def test_an_extra_payment_is_all_principal_and_leaves_the_bill_due(owner):
    checking = new_account(owner, amount="5000")
    loan = post(owner, "/loans", loan_terms(checking, name="Electrical work loan", owed="10000"))
    paid = owner.post(
        f"/api/loans/{loan['account_id']}/payments", json={"date": TODAY, "amount": "500.00", "extra": True}
    )
    assert paid.status_code == 200, paid.text
    after = paid.json()
    assert Decimal(after["owed"]) == Decimal("9500")
    assert after["payments"][0] == {
        "date": TODAY,
        "principal": "500.00",
        "interest": "0.00",
        "escrow": "0.00",
        "extra": True,
    }
    assert after["bill"]["next_due"] == loan["bill"]["next_due"]
    entries = owner.get("/api/transactions").json()
    assert [(e["kind"], e["amount"]) for e in entries] == [("transfer", "500.00")]


def test_payoff_totals_are_shown_in_bitcoin_at_todays_price(owner):
    checking = new_account(owner, amount="5000")
    loan = post(owner, "/loans", loan_terms(checking, name="Gooding loan", owed="10000"))
    assert owner.get(f"/api/loans/{loan['account_id']}/payoff").json()["bitcoin"] is None
    post(owner, "/rates", {"day": TODAY, "usd_per_btc": "100000"})
    result = owner.get(f"/api/loans/{loan['account_id']}/payoff", params={"extra": "100"}).json()
    # $1 is 1,000 bitcoin at $100,000 per BTC.
    assert result["bitcoin"]["owed"] == "10000000"
    assert result["bitcoin"]["interest_saved"] == str(int(Decimal(result["interest_saved"]) * 1000))
