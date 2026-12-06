import csv
import hashlib
import io
import re
import secrets
import sys
import threading
from contextlib import closing
from datetime import date, timedelta

import identity
import partner
import users
from payers import name_words

OTP_MINUTES, OTP_TRIES = 5, 3
BUDGET_EGP = 1_000_000
NEW_BORROWERS_PER_DAY = 100
PACING_AFTER_DAYS, PACING_MIN_USERS, PACING_MAX_UNPAID = 35, 20, 0.20
GRACE_DAYS, DEBIT_TRIES = 5, 3
WALLET = re.compile(r"^01[0125][0-9]{8}$")
IBAN = re.compile(r"^EG[0-9]{27}$")
MONEY_LOCK = threading.Lock()

SCHEMA = """
CREATE TABLE IF NOT EXISTS payout_accounts (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    account TEXT UNIQUE NOT NULL,
    holder TEXT NOT NULL,
    kind TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS contracts (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    amount REAL NOT NULL, fee REAL NOT NULL,
    code_hash TEXT NOT NULL,
    expires TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'waiting'
);
CREATE TABLE IF NOT EXISTS waitlist (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    amount REAL NOT NULL,
    since TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS paydays (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    payday TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS repay_requests (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    payday TEXT NOT NULL, amount REAL NOT NULL,
    ref TEXT, status TEXT NOT NULL
);
"""


class Waitlisted(Exception):
    pass


def connect():
    con = users.connect()
    con.executescript(SCHEMA)
    return con


def stamp(t):
    return t.isoformat(timespec="seconds")


def own_name(holder, name):
    a, b = name_words(holder), name_words(name)
    return len(min(a, b, key=len)) >= 2 and (a <= b or b <= a)


def set_payout_account(user, account, holder):
    account = account.replace(" ", "").upper()
    kind = "wallet" if WALLET.match(account) else "bank" if IBAN.match(account) else None
    if kind is None:
        raise ValueError("enter a wallet number (01xxxxxxxxx) or an Egyptian IBAN (EG + 27 digits)")
    found = partner.account_holder(account, holder)
    if not own_name(found, user["name"]):
        raise ValueError(f"this account is in the name of {found}, not {user['name']}: payouts only go to your own account")
    with closing(connect()) as con, con:
        other = con.execute("SELECT user_id FROM payout_accounts WHERE account = ?", (account,)).fetchone()
        if other and other["user_id"] != user["id"]:
            raise ValueError("this account is already linked to another Finexa user")
        con.execute("INSERT OR REPLACE INTO payout_accounts VALUES (?, ?, ?, ?)", (user["id"], account, found, kind))
    return payout_account(user["id"])


def payout_account(user_id):
    with closing(connect()) as con:
        row = con.execute("SELECT * FROM payout_accounts WHERE user_id = ?", (user_id,)).fetchone()
    return row and {"account": row["account"], "masked": "•••• " + row["account"][-4:], "holder": row["holder"],
                    "kind": row["kind"]}


def total_unpaid():
    with closing(connect()) as con:
        out = con.execute("SELECT SUM(CASE type WHEN 'repayment' THEN -amount ELSE amount END) FROM ledger "
                          "WHERE user_id != ?", (users.DEMO_USER_ID,)).fetchone()[0]
    return round(out or 0, 2)


def check_budget(user_id, total, today):
    with closing(connect()) as con, con:
        if total_unpaid() + total <= BUDGET_EGP:
            con.execute("DELETE FROM waitlist WHERE user_id = ?", (user_id,))
            return
        con.execute("INSERT OR IGNORE INTO waitlist VALUES (?, ?, ?)", (user_id, total, str(today)))
        since = con.execute("SELECT since FROM waitlist WHERE user_id = ?", (user_id,)).fetchone()["since"]
        place = con.execute("SELECT COUNT(*) FROM waitlist WHERE since <= ?", (since,)).fetchone()[0]
    raise Waitlisted(f"Finexa's lending budget is used up for now. You are number {place} on the waiting list: "
                     "try again when repayments come in.")


def first_advances():
    with closing(connect()) as con:
        rows = con.execute("SELECT * FROM ledger WHERE user_id != ? ORDER BY date, id", (users.DEMO_USER_ID,)).fetchall()
    first = {}
    for r in rows:
        if r["type"] == "withdrawal" and r["user_id"] not in first:
            first[r["user_id"]] = r["date"]
    out = {}
    for uid, day in first.items():
        until = str(date.fromisoformat(day) + timedelta(days=PACING_AFTER_DAYS))
        owed = sum(r["amount"] for r in rows if r["user_id"] == uid and r["type"] != "repayment" and r["date"] == day)
        paid = sum(r["amount"] for r in rows if r["user_id"] == uid and r["type"] == "repayment" and r["date"] <= until)
        out[uid] = (day, owed, paid)
    return out


def check_pacing(user_id, items, today):
    if any(i["type"] == "withdrawal" for i in items):
        return
    firsts = first_advances()
    if sum(day == str(today) for day, _, _ in firsts.values()) >= NEW_BORROWERS_PER_DAY:
        raise ValueError("Finexa lets in a set number of new users a day and today's places are taken: try tomorrow.")
    old = [(owed, paid) for day, owed, paid in firsts.values()
           if date.fromisoformat(day) + timedelta(days=PACING_AFTER_DAYS) < today]
    unpaid = sum(paid < owed for owed, paid in old)
    if len(old) >= PACING_MIN_USERS and unpaid / len(old) > PACING_MAX_UNPAID:
        raise ValueError("New users are paused for now while earlier first advances are repaid: try again later.")


def hash_code(code):
    return hashlib.sha256(code.encode()).hexdigest()


def new_contract(user_id, amount, fee):
    code = f"{secrets.randbelow(10 ** 6):06d}"
    cid = secrets.token_hex(8)
    with closing(connect()) as con, con:
        con.execute("INSERT INTO contracts (id, user_id, amount, fee, code_hash, expires) VALUES (?, ?, ?, ?, ?, ?)",
                    (cid, user_id, amount, fee, hash_code(code), stamp(users.now() + timedelta(minutes=OTP_MINUTES))))
    return {"contract_id": cid, "amount": amount, "fee": fee, "total": round(amount + fee, 2),
            "expires_in_minutes": OTP_MINUTES, "demo_code": code}


def sign(user_id, contract_id, code):
    with closing(connect()) as con, con:
        row = con.execute("SELECT * FROM contracts WHERE id = ? AND user_id = ?", (contract_id, user_id)).fetchone()
        if row is None or row["status"] != "waiting":
            raise ValueError("this contract is not waiting for a signature: start the withdrawal again")
        if row["expires"] < stamp(users.now()) or row["tries"] >= OTP_TRIES:
            con.execute("UPDATE contracts SET status = 'expired' WHERE id = ?", (contract_id,))
            con.commit()
            raise ValueError("the code has expired: start the withdrawal again")
        if not secrets.compare_digest(hash_code(code), row["code_hash"]):
            con.execute("UPDATE contracts SET tries = tries + 1 WHERE id = ?", (contract_id,))
            con.commit()
            raise PermissionError(f"wrong code ({OTP_TRIES - row['tries'] - 1} tries left)")
        con.execute("UPDATE contracts SET status = 'signed' WHERE id = ?", (contract_id,))
        return {"amount": row["amount"], "fee": row["fee"]}


def pay_out(user, amount, fee, today):
    account = payout_account(user["id"])
    result = partner.payout(account["account"], amount)
    if result["ok"]:
        users.withdraw(user["id"], str(today), amount, account["kind"])
        users.charge_fee(user["id"], str(today), fee)
    return {**result, "to": f"{account['kind']} {account['masked']}"}


def pending_request(con, user_id, payday):
    return con.execute("SELECT * FROM repay_requests WHERE user_id = ? AND payday = ? AND status = 'pending'",
                       (user_id, str(payday))).fetchone()


def collect(user, payday, today):
    with closing(connect()) as con, con:
        con.execute("INSERT OR REPLACE INTO paydays VALUES (?, ?)", (user["id"], str(payday)))
    items = users.ledger(user["id"])
    due = users.owed(items, before=str(payday))
    deadline = payday + timedelta(days=GRACE_DAYS)
    base = {"owed": max(due, 0), "due_date": str(deadline)}
    if due <= 0:
        return {**base, "status": "nothing_owed"}
    on_time = today <= deadline
    account = payout_account(user["id"])
    with closing(connect()) as con, con:
        if user["method"] == "bank" and user.get("debit_mandate") and account:
            for tries in range(1, DEBIT_TRIES + 1):
                if partner.debit(account["account"], due)["ok"]:
                    users.repay(user["id"], str(today), due, on_time)
                    con.execute("UPDATE repay_requests SET status = 'cancelled' WHERE user_id = ? AND status = 'pending'",
                                (user["id"],))
                    return {**base, "status": "paid", "by": "bank debit", "tries": tries, "on_time": on_time, "owed": 0}
        if not on_time and user.get("backup_card") and partner.charge_card(user["backup_card"], due)["ok"]:
            users.repay(user["id"], str(today), due, False)
            con.execute("UPDATE repay_requests SET status = 'cancelled' WHERE user_id = ? AND status = 'pending'",
                        (user["id"],))
            return {**base, "status": "paid", "by": "saved card", "on_time": False, "owed": 0}
        request = pending_request(con, user["id"], payday)
        if request is None and account:
            sent = partner.send_request(account["account"], due)
            if sent["ok"]:
                con.execute("INSERT INTO repay_requests (user_id, payday, amount, ref, status) VALUES (?, ?, ?, ?, ?)",
                            (user["id"], str(payday), due, sent["ref"], "pending"))
                request = pending_request(con, user["id"], payday)
    return {**base, "status": "waiting_for_approval" if on_time else "late",
            "request": request and {"id": request["id"], "amount": due}}


def approve(user, amount, today):
    with closing(connect()) as con, con:
        request = con.execute("SELECT * FROM repay_requests WHERE user_id = ? AND status = 'pending' ORDER BY id",
                              (user["id"],)).fetchone()
        if request is None:
            raise LookupError("there is no repayment request waiting")
        due = users.owed(users.ledger(user["id"]), before=request["payday"])
        paid = round(min(amount or due, due), 2)
        clears = paid >= due
        deadline = date.fromisoformat(request["payday"]) + timedelta(days=GRACE_DAYS)
        users.repay(user["id"], str(today), paid, (today <= deadline) if clears else None)
        if clears:
            con.execute("UPDATE repay_requests SET status = 'paid' WHERE id = ?", (request["id"],))
    return {"paid": paid, "still_owed": round(due - paid, 2), "cleared": clears}


def run_daily(today):
    with closing(connect()) as con:
        rows = con.execute("SELECT u.*, p.payday FROM paydays p JOIN users u ON u.id = p.user_id").fetchall()
    out = {}
    for row in rows:
        user = {k: row[k] for k in users.PUBLIC}
        result = collect(user, date.fromisoformat(row["payday"]), today)
        if result["status"] != "nothing_owed":
            out[user["id"]] = result
    return out


BUREAU_COLUMNS = ["user_id", "national_id_last4", "phone", "date", "type", "amount", "on_time"]


def bureau_csv():
    with closing(identity.connect()) as con:
        rows = con.execute("SELECT l.user_id, i.id_last4, u.phone, l.date, l.type, l.amount, l.on_time FROM ledger l "
                           "JOIN users u ON u.id = l.user_id LEFT JOIN identity i ON i.user_id = l.user_id "
                           "ORDER BY l.user_id, l.date, l.id").fetchall()
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(BUREAU_COLUMNS)
    for r in rows:
        on_time = "" if r["on_time"] is None else ("yes" if r["on_time"] else "no")
        writer.writerow([r["user_id"], r["id_last4"] or "", r["phone"], r["date"], r["type"], r["amount"], on_time])
    return out.getvalue()


if __name__ == "__main__":
    from config import TODAY
    if sys.argv[1:] != ["daily"]:
        raise SystemExit("usage: python payments.py daily    (runs the repayment ladder for everyone who still owes)")
    for user_id, result in run_daily(TODAY).items():
        print(user_id, result["status"], result.get("by", ""), result["owed"])
