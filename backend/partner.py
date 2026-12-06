import secrets

FAIL = set()


def _result(call):
    ok = call not in FAIL
    return {"ok": ok, "ref": f"sim_{call}_{secrets.token_hex(4)}" if ok else None}


def account_holder(account, holder):
    return holder


def payout(account, amount):
    return _result("payout")


def sign_mandate(account):
    return _result("mandate")


def debit(account, amount):
    return _result("debit")


def send_request(account, amount):
    return _result("request")


def save_card(last4):
    return f"tok_{secrets.token_hex(4)} •••• {last4}"


def charge_card(card_ref, amount):
    return _result("card")
