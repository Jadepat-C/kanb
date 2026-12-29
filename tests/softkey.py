"""A software passkey ("authenticator") for the permission tests: P-256 ECDSA with nothing but the standard library.

It does what a phone or security key does in a WebAuthn ceremony: makes a key pair, hands over the public key when a
passkey is created, and signs the server's challenge when it is used. Slow (pure Python) but fine for a few dozen signatures.
Flags let a test play a device that misbehaves (not unlocked, a counter that goes backwards, the wrong site ...).
"""

import base64
import hashlib
import json
import secrets

P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
G = (0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296, 0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5)

FLAG_UP, FLAG_UV, FLAG_BE, FLAG_AT = 0x01, 0x04, 0x08, 0x40


def b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def _add(p, q):
    if p is None:
        return q
    if q is None:
        return p
    (x1, y1), (x2, y2) = p, q
    if x1 == x2 and (y1 + y2) % P == 0:
        return None
    if p == q:
        m = (3 * x1 * x1 - 3) * pow(2 * y1, -1, P) % P
    else:
        m = (y2 - y1) * pow(x2 - x1, -1, P) % P
    x3 = (m * m - x1 - x2) % P
    return x3, (m * (x1 - x3) - y1) % P


def _mul(k, pt):
    out = None
    while k:
        if k & 1:
            out = _add(out, pt)
        pt = _add(pt, pt)
        k >>= 1
    return out


def _der_int(v: int) -> bytes:
    b = v.to_bytes((v.bit_length() + 8) // 8, "big")
    return b"\x02" + bytes([len(b)]) + b


def _cbor_len(major: int, n: int) -> bytes:
    if n < 24:
        return bytes([major << 5 | n])
    if n < 256:
        return bytes([major << 5 | 24, n])
    return bytes([major << 5 | 25]) + n.to_bytes(2, "big")


def _cbor_bytes(b: bytes) -> bytes:
    return _cbor_len(2, len(b)) + b


def _cbor_text(s: str) -> bytes:
    return _cbor_len(3, len(s)) + s.encode()


class Device:
    """One passkey: its own key pair and credential id, kept by the "device"."""

    def __init__(self, credential_id: bytes = None, synced: bool = False):
        self.d = secrets.randbelow(N - 1) + 1
        self.x, self.y = _mul(self.d, G)
        self.id = credential_id or secrets.token_bytes(32)
        self.counter = 0
        self.synced = synced
        self.user_handle = b""

    # --- the public key, as COSE (CBOR): kty EC2, alg ES256, crv P-256, x, y
    def cose(self, alg: int = -7) -> bytes:
        neg = (lambda n: bytes([0x20 | (-1 - n)]))
        return (b"\xa5\x01\x02\x03" + (b"\x26" if alg == -7 else b"\x39\x01\x00") + neg(-1) + b"\x01" + neg(-2) + _cbor_bytes(self.x.to_bytes(32, "big"))
                + neg(-3) + _cbor_bytes(self.y.to_bytes(32, "big")))

    def _auth_data(self, rp_id: str, flags: int, count: int, with_key: bool, alg: int = -7) -> bytes:
        a = hashlib.sha256(rp_id.encode()).digest() + bytes([flags]) + count.to_bytes(4, "big")
        if with_key:
            a += bytes(16) + len(self.id).to_bytes(2, "big") + self.id + self.cose(alg)
        return a

    def _flags(self, uv: bool, up: bool = True) -> int:
        return (FLAG_UP if up else 0) | (FLAG_UV if uv else 0) | (FLAG_BE if self.synced else 0)

    def create(self, options: dict, origin: str, *, uv: bool = True, rp_id: str = None, challenge: bytes = None, alg: int = -7,
               type_: str = "webauthn.create", client_origin: str = None, cross_origin: bool = False) -> dict:
        """`navigator.credentials.create()`: the JSON the page sends back to the server."""
        self.user_handle = unb64(options["user"]["id"])
        rp = rp_id or options["rp"]["id"]
        client = json.dumps({"type": type_, "challenge": b64(challenge if challenge is not None else unb64(options["challenge"])),
                             "origin": client_origin or origin, "crossOrigin": cross_origin}).encode()
        auth = self._auth_data(rp, self._flags(uv) | FLAG_AT, 0, True, alg)
        att = b"\xa3" + _cbor_text("fmt") + _cbor_text("none") + _cbor_text("attStmt") + b"\xa0" + _cbor_text("authData") + _cbor_bytes(auth)
        return {"id": b64(self.id), "response": {"clientDataJSON": b64(client), "attestationObject": b64(att)}}

    def get(self, options: dict, origin: str, *, uv: bool = True, up: bool = True, rp_id: str = None, challenge: bytes = None,
            count: int = None, user_handle: bytes = None, client_origin: str = None, type_: str = "webauthn.get") -> dict:
        """`navigator.credentials.get()`: signs the challenge. The counter goes up by one unless `count` says otherwise."""
        self.counter = count if count is not None else self.counter + 1
        client = json.dumps({"type": type_, "challenge": b64(challenge if challenge is not None else unb64(options["challenge"])),
                             "origin": client_origin or origin, "crossOrigin": False}).encode()
        auth = self._auth_data(rp_id or options["rpId"], self._flags(uv, up), self.counter, False)
        z = int.from_bytes(hashlib.sha256(auth + hashlib.sha256(client).digest()).digest(), "big")
        while True:
            k = secrets.randbelow(N - 1) + 1
            r = _mul(k, G)[0] % N
            s = pow(k, -1, N) * (z + r * self.d) % N
            if r and s:
                break
        der = _der_int(r) + _der_int(s)
        sig = b"\x30" + bytes([len(der)]) + der
        return {"id": b64(self.id), "response": {
            "clientDataJSON": b64(client), "authenticatorData": b64(auth), "signature": b64(sig),
            "userHandle": b64(user_handle if user_handle is not None else self.user_handle)}}
