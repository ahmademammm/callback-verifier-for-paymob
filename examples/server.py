# The same small shop as server.ts, using only Python's standard library.
#
#   PAYMOB_HMAC_SECRET=dev-secret python3 examples/server.py
#
# Test data only. Copy the checks, not the in-memory "database".
import hashlib
import hmac
import json
import os
import re
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlsplit

SECRET = os.environ.get("PAYMOB_HMAC_SECRET", "")
if not SECRET:
    raise SystemExit("Set PAYMOB_HMAC_SECRET first.")

INTEGRATION_ID = "1234567"
OWNER = "55555"

# The values Paymob signs, in order. "error_occured" is Paymob's spelling.
SIGNED_FIELDS = """
amount_cents created_at currency error_occured has_parent_transaction id
integration_id is_3d_secure is_auth is_capture is_refunded is_standalone_payment
is_voided order.id owner pending source_data.pan source_data.sub_type
source_data.type success
""".split()

# The values are joined with nothing in between, so digits can move from one to
# the next without changing the signature. Checking each shape stops that.
WHOLE_NUMBER = r"0|[1-9][0-9]*"
SHAPES = {
    "amount_cents": WHOLE_NUMBER,
    "created_at": r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})?",
    "currency": r"[A-Z]{3}",
    "id": WHOLE_NUMBER,
    "integration_id": WHOLE_NUMBER,
    "order.id": WHOLE_NUMBER,
    "owner": WHOLE_NUMBER,
}

orders = {
    "700000001": {"reference": "TEST-1", "amount_cents": "10000", "currency": "EGP", "status": "waiting", "deliveries": 0},
    "700000002": {"reference": "SOMEONE-ELSES-ORDER", "amount_cents": "10000", "currency": "EGP", "status": "waiting", "deliveries": 0},
}
seen = set()


def signed_values(transaction):
    """Return the signed values as text, or None if one has the wrong shape."""
    values = {}
    for field in SIGNED_FIELDS:
        value = transaction
        for key in field.split("."):
            value = value.get(key) if isinstance(value, dict) else None
        if field.startswith("source_data."):
            text = "" if value is None else str(value)
        elif field in SHAPES:
            text = str(value)
            if not re.fullmatch(SHAPES[field], text, re.ASCII):
                return None
        else:
            text = str(value).lower()  # Python writes True, Paymob signs "true"
            if text not in ("true", "false"):
                return None
        values[field] = text
    return values


def handle(body, received):
    """Return the status code to answer with."""
    try:
        callback = json.loads(body)
    except ValueError:
        return 400
    if not isinstance(callback, dict):
        return 400
    if callback.get("type") != "TRANSACTION":
        return 200

    values = signed_values(callback.get("obj"))
    if values is None:
        return 400
    text = "".join(values[field] for field in SIGNED_FIELDS)
    expected = hmac.new(SECRET.encode(), text.encode(), hashlib.sha512).hexdigest()
    if not hmac.compare_digest(expected.encode(), received.lower().encode()):
        return 400
    if values["integration_id"] != INTEGRATION_ID or values["owner"] != OWNER:
        return 400

    # A refund is a transaction of its own and also says success: true.
    if values["has_parent_transaction"] == "true":
        return 200
    if values["pending"] == "true":
        return 200
    if values["success"] != "true" or values["error_occured"] == "true":
        return 200

    if values["is_voided"] == "true":
        state = "voided"
    elif values["is_refunded"] == "true":
        state = "refunded"
    elif values["is_auth"] == "true":
        return 200  # the money is only held
    else:
        state = "paid"

    # In a real shop, saving the key and updating the order belong in one
    # database transaction. The state is part of the key because a refund sends
    # the original payment again with the same ID.
    key = (values["id"], state)
    if key in seen:
        return 200
    seen.add(key)

    # Look the order up by Paymob's order ID. merchant_order_id isn't signed.
    order = orders.get(values["order.id"])
    if order is None:
        return 200
    if state != "paid":
        order["status"] = state
    elif (
        order["status"] == "waiting"
        and values["amount_cents"] == order["amount_cents"]
        and values["currency"] == order["currency"]
    ):
        order["status"] = "paid"
        order["deliveries"] += 1
    return 200


class Shop(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/orders":
            return self.answer(404)
        self.answer(200, json.dumps(list(orders.values()), indent=2))

    def do_POST(self):
        url = urlsplit(self.path)
        body = self.rfile.read(int(self.headers.get("content-length", 0)))
        if url.path != "/webhook":
            return self.answer(404)
        received = parse_qs(url.query).get("hmac", [""])[0]
        self.answer(handle(body, received))

    def answer(self, status, text=""):
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.end_headers()
        self.wfile.write(text.encode())

    def log_message(self, *args):
        pass  # the default log prints the full URL, signature included


server = HTTPServer(("127.0.0.1", int(os.environ.get("PORT", 3000))), Shop)
print(f"Listening on http://127.0.0.1:{server.server_port}", flush=True)
try:
    server.serve_forever()
except KeyboardInterrupt:
    pass
