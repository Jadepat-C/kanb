#!/usr/bin/env python3
"""
Permission tests for the Kanb API: every endpoint, called by people with different access to one board.

    KANB_URL=http://localhost:8080 ADMIN_USER=admin ADMIN_PASSWORD=... python3 tests/authz.py

Needs a running server and a super admin. It creates its own users (authz_<random>_…) and boards, and deletes
all of them at the end. Standard library only, so it runs anywhere Python 3.9+ does.

    KEEP=1 …        keep the test users and boards afterwards (e.g. while a scanner replays the recorded traffic)
    … --cleanup     only delete every leftover authz_ user, their boards and test board templates

For each endpoint the people are, from least to most access:
    anon (not signed in) < outsider (signed in, not on the board) < viewer < commenter < editor < owner
The test expects every person below the endpoint's minimum to be refused (401/403/404) and everyone from the
minimum up to succeed (2xx). The second half is the control: if test data were broken, refusals would pass for the
wrong reason. Destructive calls get a fresh throwaway item each time. Afterwards it also checks a set of
cross-board tricks (using one board's IDs from another board), and that refused calls changed nothing.
"""

import base64
import hashlib
import http.client
import http.cookiejar
import http.server
import json
import os
import re
import secrets
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

uuid_zero = "00000000-0000-0000-0000-000000000000"
BASE = os.environ.get("KANB_URL", "http://localhost:8080").rstrip("/")
ADMIN_USER = os.environ.get("ADMIN_USER", "admin")
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "")
ROLES = ["anon", "outsider", "viewer", "commenter", "editor", "owner"]
RUN = secrets.token_hex(3)
PASSWORDS: list = []  # every password the test sets, to check none ends up in the activity log
VERBOSE = os.environ.get("VERBOSE") == "1"


# ---------------------------------------------------------------- HTTP

class Client:
    def __init__(self, name: str):
        self.name = name
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))
        self.id: Optional[str] = None
        self.bearer: Optional[str] = None  # an API token instead of the session cookie
        self.password: Optional[str] = None  # set for the test users made by make_user

    def call(self, method: str, path: str, body: Any = None, raw: Optional[bytes] = None, ctype: Optional[str] = None):
        data, headers = None, {"Origin": BASE}
        if self.bearer:
            headers["Authorization"] = "Bearer " + self.bearer
        if raw is not None:
            data, headers["Content-Type"] = raw, ctype or "application/octet-stream"
        elif body is not None or method not in ("GET", "DELETE"):
            data, headers["Content-Type"] = json.dumps(body if body is not None else {}).encode(), "application/json"
        req = urllib.request.Request(BASE + "/api" + path, data=data, method=method, headers=headers)
        try:
            with self.opener.open(req, timeout=30) as r:
                return r.status, parse(r.read())
        except urllib.error.HTTPError as e:
            return e.code, parse(e.read())

    def ok(self, method: str, path: str, body: Any = None, **kw):
        status, data = self.call(method, path, body, **kw)
        if not 200 <= status < 300:
            raise SystemExit(f"setup failed: {self.name} {method} {path} -> {status} {data}")
        return data

    def upload(self, path: str, filename: str, content: bytes, ctype: str = "text/plain", options: Any = None):
        boundary = "authz" + secrets.token_hex(8)
        raw = b""
        if options is not None:
            raw += (f'--{boundary}\r\nContent-Disposition: form-data; name="options"\r\n\r\n' + json.dumps(options) + "\r\n").encode()
        raw += (
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\n'
            f"Content-Type: {ctype}\r\n\r\n"
        ).encode() + content + f"\r\n--{boundary}--\r\n".encode()
        return self.call("POST", path, raw=raw, ctype=f"multipart/form-data; boundary={boundary}")

    def hop(self, url: str):
        """GET without following redirects: (status, Location). `url` is an API path or a full URL; cookies kept."""
        class Stop(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *a, **kw):
                return None
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar), Stop)
        full = url if url.startswith("http") else BASE + "/api" + url
        try:
            with opener.open(urllib.request.Request(full, headers={"Origin": BASE}), timeout=30) as r:
                return r.status, r.headers.get("Location")
        except urllib.error.HTTPError as e:
            return e.code, e.headers.get("Location")

    def download(self, path: str) -> bytes:
        req = urllib.request.Request(BASE + "/api" + path, headers={"Origin": BASE})
        with self.opener.open(req, timeout=60) as r:
            return r.read()

    def websocket(self, path: str) -> int:
        """Status of a WebSocket upgrade (101 = connected)."""
        u = urllib.parse.urlparse(BASE)
        conn = (http.client.HTTPSConnection if u.scheme == "https" else http.client.HTTPConnection)(u.hostname, u.port, timeout=10)
        cookies = "; ".join(f"{c.name}={c.value}" for c in self.jar)
        headers = {"Origin": BASE, "Connection": "Upgrade", "Upgrade": "websocket", "Sec-WebSocket-Version": "13",
                   "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ=="}
        if cookies:
            headers["Cookie"] = cookies
        conn.request("GET", "/api" + path, headers=headers)
        status = conn.getresponse().status
        conn.close()
        return status


def parse(b: bytes):
    try:
        return json.loads(b) if b else None
    except ValueError:
        return b[:200]


# ---------------------------------------------------------------- fixtures

def login(name: str, password: str) -> Client:
    c = Client(name)
    c.ok("POST", "/auth/login", {"username": name, "password": password})
    c.id = c.ok("GET", "/me")["id"]
    return c


def make_user(admin: Client, role: str) -> Client:
    username = f"authz_{RUN}_{role}"
    first = "Temp" + secrets.token_hex(6)
    admin.ok("POST", "/admin/users", {"username": username, "display_name": f"authz {role}", "email": None, "password": first,
                                      "is_super_admin": False, "can_create_boards": True, "locale": "en", "send_invite": False})
    c = Client(username)
    c.ok("POST", "/auth/login", {"username": username, "password": first})
    final = "Authz-" + secrets.token_hex(8)
    PASSWORDS.extend([first, final])
    c.ok("POST", "/me/password", {"current_password": first, "new_password": final})  # admin-set passwords must be changed first
    c = login(username, final)
    c.password = final
    return c


@dataclass
class World:
    admin: Client
    people: dict  # role name -> Client (anon has no session)
    extra: Client  # a sixth person, used for adding/removing members
    f: dict = field(default_factory=dict)  # fixture ids


def build_world() -> World:
    if not ADMIN_PASSWORD:
        raise SystemExit("set ADMIN_PASSWORD (and ADMIN_USER) for a super admin")
    admin = login(ADMIN_USER, ADMIN_PASSWORD)
    people = {"anon": Client("anon")}
    for r in ROLES[1:]:
        people[r] = make_user(admin, r)
    w = World(admin, people, make_user(admin, "extra"))
    o, f = people["owner"], w.f

    f["board"] = o.ok("POST", "/boards", {"name": f"authz {RUN}", "description": "", "lists": ["One", "Two"]})["id"]
    b = o.ok("GET", f"/boards/{f['board']}")
    f["list"], f["list2"] = b["lists"][0]["id"], b["lists"][1]["id"]
    f["status"] = b["statuses"][0]["id"]
    roles = {r["name"]: r["id"] for r in b["roles"]}
    f["role_viewer"], f["role_editor"] = roles["Viewer"], roles["Editor"]
    for person, role in (("viewer", "Viewer"), ("commenter", "Commenter"), ("editor", "Editor")):
        o.ok("POST", f"/boards/{f['board']}/members", {"user_id": people[person].id, "role_id": roles[role]})
    f["label"] = o.ok("POST", f"/boards/{f['board']}/labels", {"name": "authz", "color": "#ff0000"})["id"]
    f["secret_title"] = f"authz secret {RUN}"
    f["card"] = o.ok("POST", f"/lists/{f['list']}/cards", {"title": f["secret_title"], "description": "top secret"})["id"]
    f["card2"] = o.ok("POST", f"/lists/{f['list']}/cards", {"title": "second", "description": ""})["id"]
    o.ok("PUT", f"/cards/{f['card']}/labels", {"ids": [f["label"]]})
    o.ok("PATCH", f"/cards/{f['card']}", {"due_at": "2030-01-15T09:00:00Z"})
    o.ok("PUT", f"/cards/{f['card2']}/dependencies", {"ids": [f["card"]]})
    f["comment"] = o.ok("POST", f"/cards/{f['card']}/comments", {"body": "owner's comment"})["id"]
    status, att = o.upload(f"/cards/{f['card']}/attachments", "secret.txt", b"secret file")
    assert status == 200, att
    f["file"] = att["id"]
    f["template"] = o.ok("POST", f"/boards/{f['board']}/templates", {"name": "tpl", "title": "From template", "description": ""})["id"]
    f["recurrence"] = o.ok("POST", f"/boards/{f['board']}/recurrences",
                           {"template_id": f["template"], "list_id": f["list"], "freq": "weekly", "every": 1, "weekdays": [1], "at_time": "09:00", "enabled": False})["id"]
    f["board_contact"] = o.ok("POST", f"/boards/{f['board']}/contact-points",
                              {"kind": "webhook", "name": "team", "config": {"url": "https://example.com/authz"}, "enabled": False})["id"]
    f["my_contact"] = o.ok("POST", "/me/contact-points", {"kind": "webhook", "name": "mine", "config": {"url": "https://example.com/mine"}, "enabled": False})["id"]
    f["board_template"] = o.ok("POST", "/board-templates", {"name": f"authz bt {RUN}", "data": {"lists": [{"name": "A"}], "statuses": [], "labels": [], "card_templates": [], "cards": []}})["id"]

    # the outsider's own board, to try mixing its ids with the owner's
    x = people["outsider"]
    f["x_board"] = x.ok("POST", "/boards", {"name": f"authz outsider {RUN}", "description": "", "lists": ["Mine"]})["id"]
    xb = x.ok("GET", f"/boards/{f['x_board']}")
    f["x_list"], f["x_status"] = xb["lists"][0]["id"], xb["statuses"][0]["id"]
    f["x_card"] = x.ok("POST", f"/lists/{f['x_list']}/cards", {"title": "outsider card", "description": ""})["id"]
    return w


# fresh throwaway items for destructive calls (made by the owner)
def fresh(w: World, kind: str) -> dict:
    o, f = w.people["owner"], w.f
    if kind == "card":
        return {"card": o.ok("POST", f"/lists/{f['list']}/cards", {"title": "throwaway", "description": ""})["id"]}
    if kind == "archived_card":
        c = fresh(w, "card")["card"]
        o.ok("DELETE", f"/cards/{c}")
        return {"card": c}
    if kind == "list":
        return {"list": o.ok("POST", f"/boards/{f['board']}/lists", {"name": "throwaway"})["id"]}
    if kind == "archived_list":
        lst = fresh(w, "list")["list"]
        o.ok("POST", f"/lists/{lst}/archive")
        return {"list": lst}
    if kind == "label":
        return {"label": o.ok("POST", f"/boards/{f['board']}/labels", {"name": "throwaway", "color": "#00ff00"})["id"]}
    if kind == "status":
        return {"status": o.ok("POST", f"/boards/{f['board']}/statuses", {"name": "throwaway", "color": "#0000ff"})["id"]}
    if kind == "role":
        return {"role": o.ok("POST", f"/boards/{f['board']}/roles", {"name": "throwaway" + secrets.token_hex(2), "permissions": []})["id"]}
    if kind == "comment":
        return {"comment": o.ok("POST", f"/cards/{f['card']}/comments", {"body": "throwaway"})["id"]}
    if kind == "file":
        status, a = o.upload(f"/cards/{f['card']}/attachments", "throwaway.txt", b"x")
        return {"file": a["id"]}
    if kind == "template":
        return {"template": o.ok("POST", f"/boards/{f['board']}/templates", {"name": "throwaway", "title": "t", "description": ""})["id"]}
    if kind == "recurrence":
        return {"recurrence": o.ok("POST", f"/boards/{f['board']}/recurrences", {"template_id": f["template"], "list_id": f["list"], "freq": "daily", "every": 1, "at_time": "09:00", "enabled": False})["id"]}
    if kind == "board_contact":
        return {"board_contact": o.ok("POST", f"/boards/{f['board']}/contact-points", {"kind": "webhook", "name": "t", "config": {"url": "https://example.com/t"}, "enabled": False})["id"]}
    if kind in ("tuser", "session"):  # a throwaway signed-in account (signing it out must not touch the test's people)
        u = make_user(w.admin, "t" + secrets.token_hex(2))
        if kind == "tuser":
            return {"tuser": u.id}
        return {"session": w.admin.ok("GET", f"/admin/users/{u.id}/sessions")[0]["id"]}
    if kind == "member":  # the extra person on the board, to be changed or removed
        o.call("DELETE", f"/boards/{f['board']}/members/{w.extra.id}")
        o.ok("POST", f"/boards/{f['board']}/members", {"user_id": w.extra.id, "role_id": f["role_viewer"]})
        return {"member": w.extra.id}
    if kind == "board":  # a whole board with the same people on it
        bid = o.ok("POST", "/boards", {"name": "authz throwaway", "description": ""})["id"]
        roles = {r["name"]: r["id"] for r in o.ok("GET", f"/boards/{bid}")["roles"]}
        for person, role in (("viewer", "Viewer"), ("commenter", "Commenter"), ("editor", "Editor")):
            o.ok("POST", f"/boards/{bid}/members", {"user_id": w.people[person].id, "role_id": roles[role]})
        return {"board": bid}
    if kind == "dept":
        return {"dept": w.admin.ok("POST", "/admin/departments", {"name": "authz dept " + RUN + secrets.token_hex(3)})["id"]}
    if kind == "time":  # the editor's own entry
        return {"time": w.people["editor"].ok("POST", f"/cards/{f['card']}/time", {"minutes": 5})["id"]}
    if kind == "token":  # someone else's API token
        return {"token": w.extra.ok("POST", "/me/tokens", {"name": "authz", "scope": "read", "expires_days": 1})["info"]["id"]}
    if kind == "provider":  # a switched-off single sign-on provider
        before = {p["id"] for p in w.admin.ok("GET", "/admin/sso")["providers"]}
        v = w.admin.ok("POST", "/admin/sso/providers", {"enabled": False, "issuer": "", "client_id": "", "label": "authz matrix"})
        return {"provider": next(p["id"] for p in v["providers"] if p["id"] not in before)}
    if kind == "archived_board":
        bid = fresh(w, "board")["board"]
        o.ok("DELETE", f"/boards/{bid}")
        return {"board": bid}
    raise ValueError(kind)


# ---------------------------------------------------------------- cases

@dataclass
class Case:
    method: str
    path: str  # with {name} placeholders filled from fixtures
    min_role: str  # first role that is allowed; "admin" = super admins only; "none" = nobody (cross-board tricks)
    body: Any = None
    fresh: Optional[str] = None
    upload: bool = False
    note: str = ""


B = "/boards/{board}"
CASES = [
    # boards
    Case("GET", B, "viewer"),
    Case("PATCH", B, "owner", {"description": "changed"}),
    Case("DELETE", B, "owner", fresh="board", note="archive board"),
    Case("POST", B + "/restore", "owner", fresh="archived_board"),
    Case("DELETE", B + "/permanent", "owner", fresh="board"),
    Case("GET", B + "/archived-cards", "viewer"),
    Case("GET", B + "/analytics", "owner", note="the Editor role doesn't have View analytics"),
    Case("GET", B + "/analytics?days=365", "owner"),
    Case("GET", B + "/analytics/dashboard", "owner"),
    Case("PUT", B + "/analytics/dashboard/mine", "owner", body={"items": []}),
    Case("POST", B + "/analytics/query", "owner", body={"spec": {"measure": "cards", "group": "column", "chart": "bar"}}),
    Case("PUT", B + "/analytics/dashboard", "owner", body={"items": [{"id": "b-kpis", "width": "full", "builtin": "kpis"}]}),
    Case("GET", B + "/archived-lists", "viewer"),
    Case("GET", B + "/export?format=json", "viewer"),
    Case("GET", B + "/export?format=zip", "viewer"),
    Case("POST", B + "/save-as-template", "viewer", {"name": "authz copy " + RUN, "include_cards": False}, note="any board member may copy a board's setup into a new template"),
    # lists
    Case("POST", B + "/lists", "owner", {"name": "new"}),
    Case("PATCH", "/lists/{list}", "owner", {"name": "renamed"}),
    Case("DELETE", "/lists/{list}", "owner", fresh="list"),
    Case("POST", "/lists/{list}/archive", "owner", fresh="list"),
    Case("POST", "/lists/{list}/restore", "owner", fresh="archived_list"),
    Case("POST", "/lists/{list}/sort", "editor", {"by": "title", "desc": False}),
    # labels, statuses, roles, members
    Case("POST", B + "/labels", "editor", {"name": "l", "color": "#123456"}),
    Case("PATCH", "/labels/{label}", "editor", {"name": "l2"}, fresh="label"),
    Case("DELETE", "/labels/{label}", "editor", fresh="label"),
    Case("POST", B + "/statuses", "owner", {"name": "s", "color": "#123456"}),
    Case("PATCH", "/statuses/{status}", "owner", {"name": "s2"}, fresh="status"),
    Case("DELETE", "/statuses/{status}", "owner", fresh="status"),
    Case("POST", B + "/roles", "owner", {"name": "r", "permissions": []}),
    Case("PATCH", "/roles/{role}", "owner", {"name": "r2"}, fresh="role"),
    Case("DELETE", "/roles/{role}", "owner", fresh="role"),
    Case("POST", B + "/members", "owner", {"user_id": "{extra_id}", "role_id": "{role_viewer}"}, fresh="member", note="re-adding is a conflict for allowed roles; the deny half is what matters"),
    Case("PATCH", B + "/members/{member}", "owner", {"role_id": "{role_editor}"}, fresh="member"),
    Case("DELETE", B + "/members/{member}", "owner", fresh="member"),
    # cards
    Case("POST", "/lists/{list}/cards", "editor", {"title": "made", "description": ""}),
    Case("GET", "/cards/{card}", "viewer"),
    Case("POST", "/cards/{card}/view", "viewer", note="remember I opened it (Recent cards)"),
    Case("PATCH", "/cards/{card}", "editor", {"title": "{secret_title}"}),
    Case("PATCH", "/cards/{card}", "editor", {"due_at": "2030-01-16T09:00:00Z"}, note="dates"),
    Case("PATCH", "/cards/{card}", "editor", {"status_id": "{status}"}, note="status"),
    Case("PATCH", "/cards/{card}", "editor", {"remind_minutes": 60}, note="due reminder"),
    Case("PATCH", "/cards/{card}", "editor", {"start_remind_minutes": 60}, note="start reminder"),
    Case("POST", "/cards/{card}/move", "editor", {"list_id": "{list}", "index": 0}),
    Case("POST", "/cards/{card}/duplicate", "editor"),
    Case("DELETE", "/cards/{card}", "editor", fresh="card", note="archive card"),
    Case("POST", "/cards/{card}/restore", "editor", fresh="archived_card"),
    Case("DELETE", "/cards/{card}/permanent", "editor", fresh="card"),
    Case("PUT", "/cards/{card}/labels", "editor", {"ids": ["{label}"]}),
    Case("PUT", "/cards/{card}/assignees", "editor", {"ids": []}),
    Case("PUT", "/cards/{card2}/dependencies", "editor", {"ids": ["{card}"]}),
    Case("GET", "/cards/{card}/timeline", "viewer"),
    Case("PUT", "/cards/{card}/calendar", "viewer", {"on": False}, note="add to my own calendar feed"),
    Case("POST", "/cards/{card}/save-template", "editor", {"name": "saved"}),
    # comments and files
    Case("POST", "/cards/{card}/comments", "commenter", {"body": "hi"}),
    Case("PATCH", "/comments/{comment}", "owner", {"body": "edited"}, note="only the author may edit; the owner wrote it"),
    Case("DELETE", "/comments/{comment}", "owner", fresh="comment", note="moderators, or the author"),
    Case("POST", "/cards/{card}/attachments", "editor", upload=True),
    Case("GET", "/files/{file}", "viewer"),
    Case("DELETE", "/attachments/{file}", "editor", fresh="file"),
    # templates, recurring, channels
    Case("POST", B + "/templates", "editor", {"name": "t", "title": "t", "description": ""}),
    Case("PATCH", "/templates/{template}", "editor", {"name": "t2"}, fresh="template"),
    Case("DELETE", "/templates/{template}", "editor", fresh="template"),
    Case("GET", B + "/recurrences", "viewer"),
    Case("POST", B + "/recurrences", "editor", {"template_id": "{template}", "list_id": "{list}", "freq": "daily", "every": 1, "at_time": "08:00", "enabled": False}),
    Case("PATCH", "/recurrences/{recurrence}", "editor", {"every": 2}, fresh="recurrence"),
    Case("DELETE", "/recurrences/{recurrence}", "editor", fresh="recurrence"),
    Case("GET", B + "/contact-points", "owner"),
    Case("POST", B + "/contact-points", "owner", {"kind": "webhook", "name": "x", "config": {"url": "https://example.com/x"}, "enabled": False}),
    Case("PATCH", "/board-contact-points/{board_contact}", "owner", {"name": "y"}, fresh="board_contact"),
    Case("DELETE", "/board-contact-points/{board_contact}", "owner", fresh="board_contact"),
    # public link settings
    Case("GET", B + "/share", "owner"),
    Case("PUT", B + "/share", "owner", {"enabled": False}),
    # my own notifications
    Case("POST", "/notifications/clear", "outsider", {"ids": []}),
    Case("PATCH", "/me", "outsider", {"notify_email": True}),
    # board templates: anyone who can create boards may add one; only the author (or a super admin) may change it
    Case("PATCH", "/board-templates/{board_template}", "owner", {"name": "authz bt renamed " + RUN}),
    # super admin only
    Case("GET", "/admin/users", "admin"),
    Case("GET", "/admin/email", "admin"),
    Case("GET", "/admin/notifications", "admin"),
    Case("GET", "/admin/storage", "admin"),
    Case("GET", "/admin/security", "admin"),
    Case("GET", "/admin/audit", "admin"),
    Case("GET", "/admin/audit?topic=failed", "admin"),
    Case("GET", "/admin/users/{extra_id}/sessions", "admin"),
    Case("DELETE", "/admin/users/{tuser}/sessions", "admin", fresh="tuser"),
    Case("DELETE", "/admin/sessions/{session}", "admin", fresh="session"),
    Case("GET", "/admin/boards", "admin"),
    Case("POST", "/admin/boards/{board}/owners", "admin", {"user_id": "{extra_id}"}, fresh="board"),
    Case("GET", "/admin/system", "admin"),
    Case("GET", "/admin/signups", "admin"),
    Case("POST", "/admin/signups/approve", "admin", {"ids": []}),
    Case("POST", "/admin/signups/reject", "admin", {"ids": []}),
    Case("GET", "/admin/announcement", "admin"),
    Case("PUT", "/admin/announcement", "admin", {"text": "", "level": "info"}),
    Case("GET", "/announcement", "outsider"),
    Case("GET", "/me/sessions", "outsider"),
    Case("DELETE", "/me/sessions", "outsider", note="sign out my other devices"),
    Case("DELETE", "/me/sessions/{session}", "none", fresh="session", note="someone else's device from my profile"),
    Case("PUT", "/admin/security", "admin", {"require_2fa": False}),
    Case("GET", "/admin/sso", "admin"),
    Case("POST", "/admin/sso/test", "admin", {"enabled": False, "issuer": "http://127.0.0.1:9", "client_id": "x"}),
    Case("PUT", "/admin/sso", "admin", {"require_sso": False}),
    Case("POST", "/admin/sso/providers", "admin", {"enabled": False, "issuer": "", "client_id": "", "label": "authz matrix"}),
    Case("PUT", "/admin/sso/providers/{provider}", "admin", {"enabled": False, "issuer": "", "client_id": "", "label": "authz matrix"}, fresh="provider"),
    Case("DELETE", "/admin/sso/providers/{provider}", "admin", fresh="provider"),
    Case("GET", "/me/sso", "outsider"),
    Case("PUT", "/cards/{card}/watch", "viewer", {"watching": True}),
    Case("GET", "/departments", "outsider"),
    Case("POST", "/admin/departments", "admin", {"name": "authz dept " + RUN}),
    Case("PATCH", "/admin/departments/{dept}", "admin", {"color": "#ff0000"}, fresh="dept"),
    Case("PUT", "/admin/departments/{dept}/members", "admin", {"add": [], "remove": []}, fresh="dept"),
    Case("DELETE", "/admin/departments/{dept}", "admin", fresh="dept"),
    Case("GET", "/cards/{card}/time", "viewer"),
    Case("POST", "/cards/{card}/time", "editor", {"minutes": 3, "note": "authz"}),
    Case("PATCH", "/time/{time}", "editor", {"note": "changed"}, fresh="time", note="the editor's own entry; owners manage the board"),
    Case("DELETE", "/time/{time}", "editor", fresh="time"),
    Case("GET", "/me/timer", "outsider"),
    Case("GET", "/me/agenda", "outsider"),
    Case("GET", "/me/tokens", "outsider"),
    Case("POST", "/me/tokens", "outsider", {"name": "authz", "scope": "read", "expires_days": 1}),
    Case("DELETE", "/me/tokens/{token}", "none", fresh="token", note="someone else's API token"),
    Case("POST", B + "/cards/bulk", "viewer", {"card_ids": ["{card}"], "action": "watch", "watching": False}),
    Case("GET", "/admin/users/{extra_id}/delete-preview", "admin"),
    Case("PATCH", "/admin/users/{extra_id}", "admin", {"display_name": "authz extra"}),
    Case("POST", "/admin/users", "admin", {"username": "authz_" + RUN + "_nope", "display_name": "", "password": "Nope-12345678", "is_super_admin": True, "can_create_boards": True, "send_invite": False}),
    Case("DELETE", "/admin/users/{extra_id}/2fa", "admin"),
    # cross-board tricks: nobody may do these
    Case("POST", "/cards/{x_card}/move", "none", {"list_id": "{list}", "index": 0}, note="move your card into a board you can't see"),
    Case("PUT", "/cards/{x_card}/dependencies", "none", {"ids": ["{card}"]}, note="depend on a card you can't see"),
    Case("POST", "/templates/{template}/copy", "none", {"board_id": "{x_board}"}, note="copy a template out of a board you can't see"),
    Case("POST", "/boards/{x_board}/recurrences", "none", {"template_id": "{template}", "list_id": "{x_list}", "freq": "daily", "every": 1, "at_time": "09:00"}, note="schedule from someone else's template"),
    Case("PATCH", "/me/contact-points/{my_contact}", "none", {"name": "hijacked"}, note="edit someone else's personal channel"),
    Case("PATCH", "/cards/{card}", "none", {"status_id": "{x_status}"}, note="give a card a status from another board"),
]


def fill(v: Any, f: dict) -> Any:
    if isinstance(v, str):
        for k, val in f.items():
            if isinstance(val, str):
                v = v.replace("{" + k + "}", val)
        return v
    if isinstance(v, list):
        return [fill(x, f) for x in v]
    if isinstance(v, dict):
        return {k: fill(x, f) for k, x in v.items()}
    return v


def attempt(w: World, who: str, case: Case, f: dict):
    c = w.admin if who == "admin" else w.people[who]
    path = fill(case.path, f)
    if case.upload:
        return c.upload(path, "upload.txt", b"hello")
    return c.call(case.method, path, fill(case.body, f))


def allowed(role: str, case: Case) -> bool:
    if case.min_role in ("admin", "none"):
        return False
    return ROLES.index(role) >= ROLES.index(case.min_role)


def denied(status: int, case: Case) -> bool:
    # cross-board tricks may also be refused as invalid input (400): the other board's id is simply not accepted
    return status in (401, 403, 404) or (case.min_role == "none" and status == 400)


# ---------------------------------------------------------------- run

def board_snapshot(w: World) -> str:
    o, f = w.people["owner"], w.f
    b = o.ok("GET", f"/boards/{f['board']}")
    keep = {
        "board": {k: b["board"].get(k) for k in ("name", "description", "color")},
        # the throwaway items the test itself makes are left out
        "lists": sorted((l["id"], l["name"]) for l in b["lists"] if l["name"] != "throwaway"),
        "labels": sorted((l["id"], l["name"]) for l in b["labels"] if l["name"] != "throwaway"),
        "members": sorted((m["user_id"], m.get("role_id")) for m in b["members"] if m["user_id"] != w.extra.id),
        "card": {k: next(c for c in b["cards"] if c["id"] == f["card"]).get(k) for k in ("title", "list_id", "status_id", "label_ids", "due_at")},
    }
    return json.dumps(keep, sort_keys=True)


def main() -> int:
    print(f"Kanb permission tests against {BASE} (run {RUN})")
    w = build_world()
    f = dict(w.f, extra_id=w.extra.id, secret_title=w.f["secret_title"])
    problems, notes, checked = [], [], 0

    try:
        before = board_snapshot(w)
        # 1. refusals: everyone below the minimum, on shared or one-per-case throwaway items
        for case in CASES:
            ff = dict(f, **fresh(w, case.fresh)) if case.fresh else f
            who_list = ["outsider"] if case.min_role == "none" else ROLES
            for who in who_list:
                if allowed(who, case):
                    continue
                status, data = attempt(w, who, case, ff)
                checked += 1
                label = f"{case.method} {case.path}{' (' + case.note + ')' if case.note else ''} as {who}"
                if who == "anon" and status != 401:
                    problems.append(f"{label}: expected 401, got {status} {data}")
                elif not denied(status, case):
                    (notes if 400 <= status < 500 else problems).append(f"{label}: expected refusal, got {status} {data}")
                elif VERBOSE:
                    print(f"  ok  {label} -> {status}")
        after = board_snapshot(w)
        if before != after:
            problems.append(f"refused calls changed the board:\n    before {before}\n    after  {after}")

        # 2. controls: the minimum role and above must succeed (fresh throwaway item for every call)
        for case in CASES:
            roles = ["admin"] if case.min_role == "admin" else [r for r in ROLES if allowed(r, case)]
            for who in roles:
                ff = dict(f, **fresh(w, case.fresh)) if case.fresh else f
                status, data = attempt(w, who, case, ff)
                checked += 1
                label = f"{case.method} {case.path}{' (' + case.note + ')' if case.note else ''} as {who}"
                if not 200 <= status < 300:
                    if case.path.endswith("/members") and status == 409:
                        continue  # already a member: fine for the control
                    problems.append(f"{label}: expected success (control), got {status} {data}")

        # 3. leaks through lists and search
        x = w.people["outsider"]
        _, res = x.call("GET", "/search?q=" + urllib.parse.quote(f["secret_title"]))
        if f["secret_title"] in json.dumps(res):
            problems.append("search shows the outsider a card from a board they can't see")
        _, cal = x.call("GET", "/calendar?from=2030-01-01T00:00:00Z&to=2030-02-01T00:00:00Z")
        if f["secret_title"] in json.dumps(cal):
            problems.append("the global calendar shows the outsider a card from a board they can't see")
        _, boards = x.call("GET", "/boards")
        if any(b["id"] == f["board"] for b in boards or []):
            problems.append("the outsider's board list includes a board they're not on")
        _, tpls = x.call("GET", "/card-templates")
        if f["template"] in json.dumps(tpls):
            problems.append("the outsider's card-template list includes another board's template")
        _, xb = x.call("GET", f"/boards/{f['x_board']}")
        if any(c["id"] == f["card"] for c in (xb or {}).get("cards", [])):
            problems.append("a card from another board shows up on the outsider's board")
        checked += 5

        # 4. live updates (WebSocket) are only for board members
        for who, expect in (("anon", False), ("outsider", False), ("viewer", True)):
            st = w.people[who].websocket(f"/boards/{f['board']}/ws")
            checked += 1
            if (st == 101) != expect:
                problems.append(f"board WebSocket as {who}: got {st}, expected {'101' if expect else 'refusal'}")
        # 5. the activity log: sign-ins and failed sign-ins are recorded, passwords never are
        n, msgs = activity_log(w)
        checked += n
        problems.extend(msgs)

        # 6. role limits: "only their own cards" and "columns for new cards"
        n, msgs = role_limits(w, f)
        checked += n
        problems.extend(msgs)

        # 7. the public link: read-only, only what the owner allows, only that board
        n, msgs = public_link(w, f)
        checked += n
        problems.extend(msgs)

        # 8. notification choices and "clear"
        n, msgs = notification_choices(w, f)
        checked += n
        problems.extend(msgs)

        # 9. importing boards
        n, msgs = import_flow(w, f)
        checked += n
        problems.extend(msgs)

        # 10. self sign-up (only when the server runs with ALLOW_SIGNUP=true)
        n, msgs = signup_flow(w)
        checked += n
        problems.extend(msgs)

        # 11. several cards at once
        n, msgs = bulk_flow(w, f)
        checked += n
        problems.extend(msgs)

        # 12. departments, time tracking, My day, Admin → Boards, API tokens
        for flow in (departments_flow, time_flow, time_perms_flow, agenda_flow, admin_boards_flow, auto_assign_flow, column_status_flow, owner_flow, bin_flow, dept_page_flow, person_card_flow, analytics_flow, recent_flow, calendar_filters_flow, time_zone_flow, recurring_dates_flow, description_diff_flow, html_text_flow, passkeys_flow, tokens_flow, getting_started_flow):
            n, msgs = flow(w, f)
            checked += n
            problems.extend(msgs)

        # 13. single sign-on, against a fake OpenID Connect provider
        n, msgs = sso_flow(w)
        checked += n
        problems.extend(msgs)
    finally:
        if os.environ.get("KEEP") == "1":
            print(f"KEEP=1: left the test users authz_{RUN}_* and their boards in place")
        else:
            cleanup(w)

    print(f"{checked} checks")
    for n in notes:
        print("  note:", n)
    if problems:
        print(f"\n{len(problems)} PROBLEM(S):")
        for p in problems:
            print("  ✗", p)
        return 1
    print("all permission checks passed")
    return 0


def activity_log(w: World):
    problems = []
    victim = w.people["viewer"]
    Client("anon").call("POST", "/auth/login", {"username": victim.name, "password": "wrong-" + secrets.token_hex(4)})
    Client("anon").call("POST", "/auth/login", {"username": f"nobody_{RUN}", "password": "wrong"})
    entries, before = [], None
    for _ in range(20):  # newest first, 100 per page
        page = w.admin.ok("GET", "/admin/audit" + (f"?before={before}" if before else ""))
        entries += page["entries"]
        if not page["more"]:
            break
        before = page["entries"][-1]["id"]
    if not any(e["kind"] == "sign_in" and e["actor_id"] == victim.id for e in entries):
        problems.append("activity log: no sign-in entry for a test user")
    if not any(e["kind"] == "sign_in_failed" and e["target_id"] == victim.id for e in entries):
        problems.append("activity log: a failed sign-in on a known account wasn't recorded")
    if not any(e["kind"] == "sign_in_failed" and e["data"].get("typed") == f"nobody_{RUN}" for e in entries):
        problems.append("activity log: a failed sign-in with an unknown name wasn't recorded")
    dump = json.dumps(entries)
    if any(p in dump for p in PASSWORDS):
        problems.append("activity log: an entry contains a password")
    return 4, problems


def public_link(w: World, f: dict):
    o, anon, x = w.people["owner"], Client("anon"), w.people["outsider"]
    problems, checked = [], 0

    def expect(label: str, ok: bool):
        nonlocal checked
        checked += 1
        if not ok:
            problems.append("public link: " + label)

    share = o.ok("PUT", f"/boards/{f['board']}/share", {"enabled": True, "comments": False, "files": False})
    token = share["url"].rsplit("/p/", 1)[1]
    st, b = anon.call("GET", f"/public/{token}")
    expect("the board opens without an account", st == 200 and any(c["id"] == f["card"] for c in b["cards"]))
    dump = json.dumps(b)
    expect("no usernames, emails, roles or templates in the board", all(k not in dump for k in ('"username"', '"email"', '"roles"', '"templates"', '"my_permissions"')))
    expect("who created a card is hidden", all(c.get("created_by") is None for c in b["cards"]))
    expect("comment and file counts hidden while off", all(c["comment_count"] == 0 and c["attachment_count"] == 0 for c in b["cards"]))
    st, c = anon.call("GET", f"/public/{token}/cards/{f['card']}")
    expect("a card opens", st == 200 and c["card"]["description"] == "top secret")
    expect("comments hidden while off", st == 200 and c["comments"] == [] and c["attachments"] == [])
    expect("files refused while off", anon.call("GET", f"/public/{token}/files/{f['file']}")[0] == 404)
    png = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000"
                        "1f15c4890000000d49444154789c63000100000500010d0a2db40000000049454e44ae426082")
    st, pic = o.upload(f"/cards/{f['card2']}/attachments?inline=1", "pic.png", png, "image/png")
    expect("pictures in descriptions load while downloads are off", st == 200 and anon.call("GET", f"/public/{token}/files/{pic['id']}")[0] == 200)
    hidden = fresh(w, "list")["list"]
    hc = o.ok("POST", f"/lists/{hidden}/cards", {"title": "in an archived column", "description": ""})["id"]
    o.ok("POST", f"/lists/{hidden}/archive")
    expect("cards in archived columns aren't in the board", hc not in json.dumps(anon.call("GET", f"/public/{token}")[1]))
    o.ok("PUT", f"/boards/{f['board']}/share", {"comments": True, "files": True})
    st, c = anon.call("GET", f"/public/{token}/cards/{f['card']}")
    expect("comments shown when allowed", st == 200 and any(m["id"] == f["comment"] for m in c["comments"]))
    expect("attachments listed when allowed", st == 200 and any(a["id"] == f["file"] for a in c["attachments"]))
    expect("files download when allowed", anon.call("GET", f"/public/{token}/files/{f['file']}")[0] == 200)
    expect("a card from another board is refused", anon.call("GET", f"/public/{token}/cards/{f['x_card']}")[0] == 404)
    gone = fresh(w, "archived_card")["card"]
    expect("an archived card is refused", anon.call("GET", f"/public/{token}/cards/{gone}")[0] == 404)
    expect("a wrong token is refused", anon.call("GET", f"/public/{'0' * 64}")[0] == 404)
    expect("a malformed token is refused", anon.call("GET", "/public/abc")[0] == 404)
    expect("nothing can be written through the link", anon.call("POST", f"/public/{token}")[0] in (404, 405))
    expect("an outsider can't read the share settings", x.call("GET", f"/boards/{f['board']}/share")[0] in (403, 404))
    # admin switch
    sec = w.admin.ok("GET", "/admin/security")
    w.admin.ok("PUT", "/admin/security", {"require_2fa": sec["require_2fa"], "public_links": False})
    try:
        expect("links stop while an admin has them off", anon.call("GET", f"/public/{token}")[0] == 404)
        expect("no new links while off", o.call("PUT", f"/boards/{f['board']}/share", {"reset": True})[0] == 400)
        w.admin.ok("PUT", "/admin/security", {"require_2fa": sec["require_2fa"]})
        expect("saving another security setting keeps links off", anon.call("GET", f"/public/{token}")[0] == 404)
    finally:
        w.admin.ok("PUT", "/admin/security", {"require_2fa": sec["require_2fa"], "public_links": sec["public_links"]})
    expect("links work again when allowed", anon.call("GET", f"/public/{token}")[0] == 200)
    new = o.ok("PUT", f"/boards/{f['board']}/share", {"reset": True})["url"].rsplit("/p/", 1)[1]
    expect("a new link replaces the old one", new != token and anon.call("GET", f"/public/{token}")[0] == 404 and anon.call("GET", f"/public/{new}")[0] == 200)
    o.ok("PUT", f"/boards/{f['board']}/share", {"enabled": False})
    expect("turning it off stops the link", anon.call("GET", f"/public/{new}")[0] == 404)
    return checked, problems


def notification_choices(w: World, f: dict):
    o, v, e = w.people["owner"], w.people["viewer"], w.people["editor"]
    problems, checked = [], 0

    def expect(label: str, ok: bool):
        nonlocal checked
        checked += 1
        if not ok:
            problems.append("notifications: " + label)

    def assigned_to_viewer():
        o.ok("PUT", f"/cards/{f['card2']}/assignees", {"ids": []})
        o.ok("PUT", f"/cards/{f['card2']}/assignees", {"ids": [v.id]})
        return [n for n in v.ok("GET", "/notifications")["items"] if n["kind"] == "assigned" and n["card_id"] == f["card2"]]

    me = v.ok("PATCH", "/me", {"notify_events": ["mentioned", "nonsense"]})
    expect("unknown kinds are dropped", me["notify_events"] == ["mentioned"])
    expect("an unticked kind isn't sent", assigned_to_viewer() == [])
    v.ok("PATCH", "/me", {"notify_events": ["assigned", "mentioned", "commented", "due_soon", "overdue"]})
    got = assigned_to_viewer()
    expect("a ticked kind is sent", len(got) >= 1)
    if got:
        st, r = e.call("POST", "/notifications/clear", {"ids": [got[0]["id"]]})
        expect("someone else can't clear my notification", st == 200 and r["cleared"] == 0)
        v.ok("POST", "/notifications/clear", {"all": True})
        left = v.ok("GET", "/notifications")
        expect("clear all empties the list", left["items"] == [] and left["unread"] == 0)
    o.ok("PUT", f"/cards/{f['card2']}/assignees", {"ids": []})
    expect("a reminder outside the list is refused", o.call("PATCH", f"/cards/{f['card']}", {"remind_minutes": 99999})[0] == 400)
    expect("a start reminder outside the list is refused", o.call("PATCH", f"/cards/{f['card']}", {"start_remind_minutes": -1})[0] == 400)
    o.ok("PATCH", f"/cards/{f['card']}", {"start_remind_minutes": 0})
    sr = next(k for k in o.ok("GET", f"/boards/{f['board']}")["cards"] if k["id"] == f["card"])
    expect("the start reminder is saved and shown on the card", sr.get("start_remind_minutes") == 0)
    o.ok("PATCH", f"/cards/{f['card']}", {"start_remind_minutes": None})
    before = o.ok("GET", "/me")["notify_events"]
    expect("\"starts soon\" can be chosen in notification settings", "starts_soon" in o.ok("PATCH", "/me", {"notify_events": ["due_soon", "starts_soon"]})["notify_events"])
    o.ok("PATCH", "/me", {"notify_events": before})

    # watching a card: notified like its assignees, only while on the board
    c = w.people["commenter"]
    v.ok("POST", "/notifications/clear", {"all": True})
    v.ok("PATCH", "/me", {"notify_events": ["commented", "card_updated"]})
    v.ok("PUT", f"/cards/{f['card2']}/watch", {"watching": True})
    expect("the card says I'm watching", v.ok("GET", f"/cards/{f['card2']}").get("watching") is True)
    expect("so does the board", f["card2"] in v.ok("GET", f"/boards/{f['board']}").get("watching", []))
    expect("someone else isn't watching", o.ok("GET", f"/cards/{f['card2']}").get("watching") is False)
    c.ok("POST", f"/cards/{f['card2']}/comments", {"body": "a comment for the watchers"})
    mine = lambda kind: [n for n in v.ok("GET", "/notifications")["items"] if n["kind"] == kind and n["card_id"] == f["card2"]]
    expect("a watcher hears about comments", len(mine("commented")) == 1)
    e.ok("PATCH", f"/cards/{f['card2']}", {"title": "second (edited)"})
    deadline = time.time() + 25  # card activity is bundled for 8 s and sent every 5 s
    while time.time() < deadline and not mine("card_updated"):
        time.sleep(1)
    expect("a watcher hears about edits", len(mine("card_updated")) == 1)
    v.ok("PUT", f"/cards/{f['card2']}/watch", {"watching": False})
    c.ok("POST", f"/cards/{f['card2']}/comments", {"body": "after unwatching"})
    expect("not after unwatching", len(mine("commented")) == 1)
    # someone who leaves the board stops watching its cards
    x = w.extra
    o.call("POST", f"/boards/{f['board']}/members", {"user_id": x.id, "role_id": f["role_viewer"]})
    x.ok("PATCH", "/me", {"notify_events": ["commented"]})
    x.ok("PUT", f"/cards/{f['card2']}/watch", {"watching": True})
    o.ok("DELETE", f"/boards/{f['board']}/members/{x.id}")
    c.ok("POST", f"/cards/{f['card2']}/comments", {"body": "after leaving"})
    expect("a member who left gets nothing", not [n for n in x.ok("GET", "/notifications")["items"] if n["card_id"] == f["card2"]])
    o.ok("POST", f"/boards/{f['board']}/members", {"user_id": x.id, "role_id": f["role_viewer"]})
    expect("and isn't watching when added again", f["card2"] not in x.ok("GET", f"/boards/{f['board']}").get("watching", []))
    v.ok("PATCH", "/me", {"notify_events": ["assigned", "mentioned", "commented", "due_soon", "overdue"]})
    return checked, problems


TRELLO = {
    "id": "b1", "name": "From Trello", "desc": "trello board", "idOrganization": None, "shortLink": "abc", "prefs": {},
    "lists": [{"id": "l2", "name": "Doing", "closed": False, "pos": 2}, {"id": "l1", "name": "To do", "closed": False, "pos": 1},
              {"id": "l3", "name": "Old", "closed": True, "pos": 3}],
    "labels": [{"id": "g", "name": "Bug", "color": "red"}, {"id": "h", "name": "", "color": "green_dark"}, {"id": "x", "name": "Evil", "color": "url(https://evil)"}],
    "members": [{"id": "m1", "fullName": "Somebody Else", "username": "nobody_here_xyz"}],
    "cards": [
        {"id": "c1", "idShort": 7, "name": "First", "desc": "hello", "idList": "l1", "closed": False, "pos": 1, "due": "2030-02-01T10:00:00.000Z",
         "dueComplete": True, "dateLastActivity": "2024-05-01T10:00:00.000Z", "idLabels": ["g", "h", "x"], "idMembers": ["m1"],
         "attachments": [{"name": "spec.pdf", "url": "https://trello.com/1/cards/c1/attachments/spec.pdf"}]},
        {"id": "c2", "idShort": 8, "name": "Second", "desc": "", "idList": "l2", "closed": True, "pos": 1, "idLabels": [], "idMembers": []},
    ],
    "checklists": [{"id": "k1", "idCard": "c1", "name": "Steps", "pos": 1,
                    "checkItems": [{"name": "two", "state": "incomplete", "pos": 2}, {"name": "one", "state": "complete", "pos": 1}]}],
    "actions": [{"type": "commentCard", "date": "2024-04-01T09:00:00.000Z", "data": {"card": {"id": "c1"}, "text": "a trello comment @someone"},
                 "memberCreator": {"fullName": "Somebody Else"}}],
}

WEKAN = {
    "_format": "wekan-board-1.0.0", "title": "From Wekan", "labels": [{"_id": "L1", "name": "Ops", "color": "blue"}],
    "lists": [{"_id": "A", "title": "Backlog", "archived": False, "sort": 0}],
    "cards": [{"_id": "C1", "title": "Wekan card", "description": "w", "listId": "A", "archived": False, "sort": 0, "labelIds": ["L1"],
               "members": ["U1"], "dueAt": "2030-03-01T00:00:00.000Z", "cardNumber": 3}],
    "checklists": [{"_id": "K", "cardId": "C1", "title": "Todo", "sort": 0}],
    "checklistItems": [{"_id": "I", "checklistId": "K", "cardId": "C1", "title": "item", "isFinished": True, "sort": 0}],
    "comments": [{"_id": "M", "text": "wekan comment", "userId": "U1", "createdAt": "2024-01-01T00:00:00.000Z"}],
    "activities": [{"activityType": "addComment", "commentId": "M", "cardId": "C1"}],
    "users": [{"_id": "U1", "username": "wekan_person_xyz", "profile": {"fullname": "Wekan Person"}}],
}


def import_flow(w: World, f: dict):
    o, anon = w.people["owner"], Client("anon")
    problems, checked = [], 0

    def expect(label: str, ok: bool):
        nonlocal checked
        checked += 1
        if not ok:
            problems.append("import: " + label)

    def imp(who: Client, name: str, data: bytes, ctype: str = "application/json", options: Any = None, path: str = "/import"):
        return who.upload(path, name, data, ctype, options if options is not None else {"name": f"authz import {RUN} {name}"})

    def cards_of(board: str):
        b = o.ok("GET", f"/boards/{board}")
        return b, b["cards"]

    # who may import
    tj = json.dumps(TRELLO).encode()
    expect("anon is refused", imp(anon, "t.json", tj)[0] == 401)
    nob = make_user(w.admin, "noboards")
    w.admin.ok("PATCH", f"/admin/users/{nob.id}", {"can_create_boards": False})
    expect("someone who can't create boards is refused", imp(nob, "t.json", tj)[0] == 403)
    expect("an unknown file is refused", imp(o, "x.bin", b"\x00\x01garbage")[0] == 400)
    expect("a damaged ZIP is refused", imp(o, "x.zip", b"PK\x03\x04garbage", "application/zip")[0] == 400)
    expect("broken JSON is refused", imp(o, "x.json", b'{"format":"kanban-board-export", "cards": [')[0] == 400)

    # the viewer wants to hear about new cards on their boards; an import must not tell them
    v = w.people["viewer"]
    imported: list = []
    v.ok("PATCH", "/me", {"notify_events": ["assigned", "mentioned", "commented", "due_soon", "overdue", "card_created"]})

    # Trello
    st, r = imp(o, "trello.json", tj, options={})
    expect(f"Trello imports ({st} {r})", st == 200 and r.get("cards") == 2)
    if st == 200:
        b, cards = cards_of(r["board_id"])
        expect("Trello: columns in board order", [l["name"] for l in b["lists"]] == ["To do", "Doing"])
        expect("Trello: board name from the file", b["board"]["name"] == "From Trello")
        first = next((c for c in cards if c["title"] == "First"), None)
        expect("Trello: card number kept", first is not None and first["number"] == 7)
        expect("Trello: closed card archived", all(c["title"] != "Second" for c in cards))
        expect("Trello: colours are only hex", all(l["color"].startswith("#") and len(l["color"]) == 7 for l in b["labels"]))
        if first:
            d = o.ok("GET", f"/cards/{first['id']}")["card"]
            expect("Trello: checklist in order", "- [x] one\n- [ ] two" in d["description"])
            expect("Trello: attachment kept as a link", "spec.pdf" in d["description"])
            expect("Trello: unmatched assignee stays as text", "Somebody Else" in d["description"])
            expect("Trello: done with a done date", first["done"] and first["done_at"].startswith("2024-05-01"))
            tl = o.ok("GET", f"/cards/{first['id']}/timeline")
            cm = [i for i in tl if i["type"] == "comment"]
            expect("Trello: comment kept with its author as a name", len(cm) == 1 and cm[0]["imported"] and cm[0]["author_name"] == "Somebody Else" and cm[0]["author_id"] is None)
        new = o.ok("POST", f"/lists/{b['lists'][0]['id']}/cards", {"title": "after import", "description": ""})
        expect("a new card gets the next number", o.ok("GET", f"/cards/{new['id']}")["card"]["number"] == 9)

    # Wekan
    st, r = imp(o, "wekan.json", json.dumps(WEKAN).encode(), options={})
    expect(f"Wekan imports ({st} {r})", st == 200 and r.get("cards") == 1)
    if st == 200:
        _, cards = cards_of(r["board_id"])
        d = o.ok("GET", f"/cards/{cards[0]['id']}")["card"]
        expect("Wekan: checklist, number and label", "- [x] item" in d["description"] and d["number"] == 3 and len(d["label_ids"]) == 1)
        tl = o.ok("GET", f"/cards/{cards[0]['id']}/timeline")
        expect("Wekan: comment found through its activity", any(i["type"] == "comment" and i["body"] == "wekan comment" for i in tl))

    # Kanb round trips: JSON, ZIP (with files) and CSV
    png = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000"
                        "1f15c4890000000d49444154789c63000100000500010d0a2db40000000049454e44ae426082")
    st, pic = o.upload(f"/cards/{f['card']}/attachments?inline=1", "pic.png", png, "image/png")
    o.ok("PATCH", f"/cards/{f['card']}", {"description": f"top secret ![](/api/files/{pic['id']})"})
    src = o.ok("GET", f"/boards/{f['board']}")
    src_numbers = sorted(c["number"] for c in src["cards"])
    for fmt_, ctype in (("json", "application/json"), ("zip", "application/zip"), ("csv", "text/csv")):
        data = o.download(f"/boards/{f['board']}/export?format={fmt_}")
        st, prev = imp(o, f"board.{fmt_}", data, ctype, path="/import/preview")
        expect(f"{fmt_}: preview ({st})", st == 200 and prev.get("cards", 0) >= len(src["cards"]))
        if fmt_ != "csv":
            expect(f"{fmt_}: the board's people are matched", st == 200 and any(p["account"] and p["account"]["id"] == w.people["editor"].id for p in prev["people"]))
        st, r = imp(o, f"board.{fmt_}", data, ctype)
        expect(f"{fmt_}: imports ({st} {r})", st == 200)
        if st != 200:
            continue
        imported.append(r["board_id"])
        b, cards = cards_of(r["board_id"])
        # CSV doesn't say which columns were archived, so cards in an archived column come back in an open one
        same = len(cards) >= len(src["cards"]) if fmt_ == "csv" else len(cards) == len(src["cards"])
        expect(f"{fmt_}: same open cards ({len(cards)} vs {len(src['cards'])})", same)
        if fmt_ in ("json", "zip"):
            expect(f"{fmt_}: card numbers kept", sorted(c["number"] for c in cards) == src_numbers)
            card = next(c for c in cards if c["number"] == next(x["number"] for x in src["cards"] if x["id"] == f["card"]))
            card2 = next(c for c in cards if c["number"] == next(x["number"] for x in src["cards"] if x["id"] == f["card2"]))
            expect(f"{fmt_}: dependency kept", card["id"] in card2["depends_on"])
            expect(f"{fmt_}: editor added as a member", any(m["user_id"] == w.people["editor"].id for m in b["members"]))
            tl = o.ok("GET", f"/cards/{card['id']}/timeline")
            expect(f"{fmt_}: comments imported, not linked to accounts", any(i["type"] == "comment" and i["imported"] and i["author_id"] is None for i in tl))
            d = o.ok("GET", f"/cards/{card['id']}")
        if fmt_ == "zip":
            files = d["attachments"]
            expect("zip: attached file copied", any(a["filename"] == "secret.txt" for a in files))
            ok_file = all(o.call("GET", f"/files/{a['id']}")[0] == 200 for a in files)
            expect("zip: copied files download", ok_file)
            expect("zip: picture link points at the copy", f"/api/files/{pic['id']}" not in d["card"]["description"] and "/api/files/" in d["card"]["description"])
            m = re.search(r"/api/files/([0-9a-f-]{36})", d["card"]["description"])
            expect("zip: the copied picture loads", bool(m) and o.call("GET", f"/files/{m.group(1)}")[0] == 200)
        if fmt_ == "json":
            expect("json: picture link left as it was (no files in JSON)", f"/api/files/{pic['id']}" in d["card"]["description"])
    # CSV made by hand: semicolons, quotes, Thai text, month-first dates
    csv_text = "Name;List;Due date;Tags\r\n\"Write, test\";Backlog;03/04/2030;a, b\r\nงานภาษาไทย;Doing;12/31/2030;\r\n"
    st, prev = imp(o, "plan.csv", csv_text.encode(), "text/csv", options={"csv": {"title": 0, "column": 1, "due": 2, "labels": 3, "day_first": False}}, path="/import/preview")
    expect(f"csv: preview with a column choice ({st})", st == 200 and prev["cards"] == 2 and prev["csv"]["headers"][0] == "Name")
    st, r = imp(o, "plan.csv", csv_text.encode(), "text/csv", options={"name": "csv " + RUN, "csv": {"title": 0, "column": 1, "due": 2, "labels": 3, "day_first": False}})
    if st == 200:
        b, cards = cards_of(r["board_id"])
        c1 = next((c for c in cards if c["title"] == "Write, test"), None)
        expect("csv: month-first date read", c1 is not None and c1["due_at"] is not None and c1["due_at"][5:7] == "03")
        expect("csv: columns and labels made", [l["name"] for l in b["lists"]] == ["Backlog", "Doing"] and len(b["labels"]) == 2)
    else:
        expect(f"csv: imports ({st} {r})", False)
    expect("csv that isn't UTF-8 is refused", imp(o, "bad.csv", b"T\xe9st\r\nx\r\n", "text/csv")[0] == 400)
    # matching people by email is for super admins only (else it reveals who has an account)
    _, me_editor = w.people["editor"].call("GET", "/me")
    if me_editor.get("email") is None:
        w.admin.ok("PATCH", f"/admin/users/{w.people['editor'].id}", {"email": f"authz_{RUN}_editor@example.com"})
    who = f"Title,Assignee\r\nx,authz_{RUN}_editor@example.com\r\n".encode()
    st, as_owner = imp(o, "who.csv", who, "text/csv", path="/import/preview")
    st2, as_admin = imp(w.admin, "who.csv", who, "text/csv", path="/import/preview")
    expect("email matching hidden from non-admins", st == 200 and all(p["account"] is None for p in as_owner["people"]))
    expect("email matching works for super admins", st2 == 200 and any(p["account"] for p in as_admin["people"]))
    # a "Done" column means finished, without inventing a finish date
    st, r = imp(o, "done.csv", b"Title,List\r\nshipped it,Done\r\nnot yet,Doing\r\n", "text/csv", options={"name": "done " + RUN})
    if st == 200:
        _, cards = cards_of(r["board_id"])
        c = next(c for c in cards if c["title"] == "shipped it")
        expect("csv: a card in a Done column is finished, with no made-up date", c["done"] and c["done_at"] is None)
    # colours are only ever #hex (they end up in style attributes, also on public links)
    expect("a colour that isn't #hex is refused", o.call("PATCH", f"/boards/{f['board']}", {"color": "url(https://example.com/x)"})[0] == 400)
    expect("a label colour that isn't #hex is refused", o.call("POST", f"/boards/{f['board']}/labels", {"name": "x", "color": "red;background:url(x)"})[0] == 400)
    # nothing was sent about the imported cards (the activity job runs every 5 s, 8 s behind)
    import time
    time.sleep(16)
    about = [n["kind"] for n in v.ok("GET", "/notifications")["items"] if n["board_id"] in imported]
    expect(f"no notifications about imported cards ({about})", about == [])
    v.ok("PATCH", "/me", {"notify_events": ["assigned", "mentioned", "commented", "due_soon", "overdue"]})
    return checked, problems


MAILPIT = os.environ.get("MAILPIT_URL", "http://127.0.0.1:58025").rstrip("/")


def confirm_token(email: str) -> Optional[str]:
    """The token in the newest confirmation email to `email`, from Mailpit (None if Mailpit isn't reachable)."""
    try:
        q = urllib.parse.quote(f"to:{email}")
        with urllib.request.urlopen(f"{MAILPIT}/api/v1/search?query={q}", timeout=10) as r:
            msgs = json.load(r).get("messages") or []
        if not msgs:
            return None
        with urllib.request.urlopen(f"{MAILPIT}/api/v1/message/{msgs[0]['ID']}", timeout=10) as r:
            text = json.load(r).get("Text", "")
        import re
        m = re.search(r"confirm-email\?token=([0-9a-f]{64})", text)
        return m.group(1) if m else None
    except Exception:
        return None


def signup_flow(w: World):
    anon = Client("anon")
    problems, checked = [], 0

    def expect(label: str, ok: bool):
        nonlocal checked
        checked += 1
        if not ok:
            problems.append("sign-up: " + label)

    opts = anon.ok("GET", "/auth/options")
    body = lambda name, **kw: dict({"username": f"authz_{RUN}_{name}", "display_name": f"authz {name}", "email": f"authz_{RUN}_{name}@example.com", "password": "Signup-" + RUN + "-pw", "locale": "en"}, **kw)
    PASSWORDS.append("Signup-" + RUN + "-pw")
    if not opts.get("signup"):
        expect("register is closed when ALLOW_SIGNUP is off", anon.call("POST", "/auth/register", body("closed"))[0] == 404)
        expect("confirm is closed when ALLOW_SIGNUP is off", anon.call("POST", "/auth/confirm", {"token": "0" * 64})[0] == 404)
        return checked, problems
    prev = w.admin.ok("GET", "/admin/signups")
    w.admin.ok("PUT", "/admin/signups", {"approval": "review", "can_create_boards": True})
    try:
        b1 = body("su1")
        st, r = anon.call("POST", "/auth/register", b1)
        expect(f"sign-up accepted ({st} {r})", st == 200 and r.get("status") in ("confirm_email", "review"))
        if r.get("status") == "confirm_email":
            st, e = Client("su1").call("POST", "/auth/login", {"username": b1["username"], "password": b1["password"]})
            expect("an unconfirmed account can't sign in", st == 403 and e.get("error") == "email_not_confirmed")
            token = confirm_token(b1["email"])
            if token is None:
                problems.append("sign-up: no confirmation email found in Mailpit (set MAILPIT_URL)")
            else:
                expect("a confirm link can't reset a password", anon.call("POST", "/auth/reset", {"token": token, "password": "Hijack-12345678"})[0] == 400)
                st, r = anon.call("POST", "/auth/confirm", {"token": token})
                expect("the confirm link moves it to review", st == 200 and r.get("status") == "review")
                expect("a confirm link works once", anon.call("POST", "/auth/confirm", {"token": token})[0] == 400)
        st, e = Client("su1").call("POST", "/auth/login", {"username": b1["username"], "password": b1["password"]})
        expect("a waiting account can't sign in, and is told why", st == 403 and e.get("error") == "pending_approval")
        st, e = Client("su1").call("POST", "/auth/login", {"username": b1["username"], "password": "wrong-password"})
        expect("a wrong password on a waiting account says nothing more", st == 401 and e.get("error") == "invalid_credentials")
        waiting = {x["username"]: x["id"] for x in w.admin.ok("GET", "/admin/signups")["waiting"]}
        su1 = waiting.get(b1["username"])
        expect("the admin sees it waiting", su1 is not None)
        expect("it isn't in the normal user list", all(u["username"] != b1["username"] for u in w.admin.ok("GET", "/admin/users")))
        if su1:
            expect("it can't be edited (and so activated) like a normal user", w.admin.call("PATCH", f"/admin/users/{su1}", {"is_active": True})[0] == 404)
            expect("only an admin can approve", w.people["owner"].call("POST", "/admin/signups/approve", {"ids": [su1]})[0] == 403)
        b2 = body("su2")
        anon.call("POST", "/auth/register", b2)
        tok2 = confirm_token(b2["email"])
        if tok2:
            anon.call("POST", "/auth/confirm", {"token": tok2})
        bundles = [n for n in w.admin.ok("GET", "/notifications")["items"] if n["kind"] == "signup" and not n["read_at"]]
        expect(f"admins get one bundled notification ({len(bundles)})", len(bundles) == 1 and bundles[0]["data"].get("count", 0) >= 2 and bundles[0]["board_id"] is None)
        bot = body("bot", website="http://spam.example")
        st, _ = anon.call("POST", "/auth/register", bot)
        expect("the hidden field quietly drops bots", st == 200 and bot["username"] not in json.dumps(w.admin.ok("GET", "/admin/signups")))
        if su1:
            expect("approve", w.admin.ok("POST", "/admin/signups/approve", {"ids": [su1]})["approved"] == 1)
            expect("an approved account can sign in", Client("su1").call("POST", "/auth/login", {"username": b1["username"], "password": b1["password"]})[0] == 200)
            expect("reject can't delete a normal account", w.admin.ok("POST", "/admin/signups/reject", {"ids": [su1]})["rejected"] == 0)
        su2 = {x["username"]: x["id"] for x in w.admin.ok("GET", "/admin/signups")["waiting"]}.get(b2["username"])
        if su2:
            expect("reject", w.admin.ok("POST", "/admin/signups/reject", {"ids": [su2]})["rejected"] == 1)
            expect("a rejected account is gone", Client("su2").call("POST", "/auth/login", {"username": b2["username"], "password": b2["password"]})[0] == 401)
        left = [n for n in w.admin.ok("GET", "/notifications")["items"] if n["kind"] == "signup" and not n["read_at"]]
        if not w.admin.ok("GET", "/admin/signups")["waiting"]:
            expect("the bundle is marked read once nobody is waiting", left == [])
        # automatic approval
        w.admin.ok("PUT", "/admin/signups", {"approval": "auto", "can_create_boards": False})
        b3 = body("su3")
        me = Client("su3")
        st, r = me.call("POST", "/auth/register", b3)
        if r.get("status") == "confirm_email":
            tok3 = confirm_token(b3["email"])
            st, r = me.call("POST", "/auth/confirm", {"token": tok3 or ""})
        expect(f"automatic approval signs them in ({r})", st == 200 and r.get("status") == "active")
        st, u = me.call("GET", "/me")
        expect("…with the admin's board setting", st == 200 and u.get("can_create_boards") is False)
    finally:
        w.admin.ok("PUT", "/admin/signups", {"approval": prev["approval"], "can_create_boards": prev["can_create_boards"]})
    return checked, problems


def role_limits(w: World, f: dict):
    """The extra person gets an Editor-like role limited to their own cards and to the first column."""
    o, me = w.people["owner"], w.extra
    problems, checked = [], 0

    def expect(label: str, status: int, ok: bool, data: Any = None):
        nonlocal checked
        checked += 1
        if ok and not 200 <= status < 300:
            problems.append(f"role limits: {label}: expected success, got {status} {data}")
        elif not ok and status not in (403, 404):
            problems.append(f"role limits: {label}: expected refusal, got {status} {data}")
        elif VERBOSE:
            print(f"  ok  role limits: {label} -> {status}")

    editor = next(r for r in o.ok("GET", f"/boards/{f['board']}")["roles"] if r["name"] == "Editor")
    role = o.ok("POST", f"/boards/{f['board']}/roles", {"name": "Limited " + RUN, "permissions": editor["permissions"],
                                                         "own_cards_only": True, "card_list_ids": [f["list"]]})
    o.call("DELETE", f"/boards/{f['board']}/members/{me.id}")
    o.ok("POST", f"/boards/{f['board']}/members", {"user_id": me.id, "role_id": role["id"]})

    # bad role settings
    st, d = o.call("PATCH", f"/roles/{role['id']}", {"card_list_ids": [f["x_list"]]})
    expect("limit a role to another board's column", 403 if st == 400 else st, False, d)
    owner_role = next(r for r in o.ok("GET", f"/boards/{f['board']}")["roles"] if r["is_owner"])
    st, d = o.call("PATCH", f"/roles/{owner_role['id']}", {"own_cards_only": True})
    expect("limit the Owner role", 403 if st == 400 else st, False, d)

    b = me.ok("GET", f"/boards/{f['board']}")
    checked += 1
    if not (b.get("my_own_cards_only") is True and b.get("my_card_list_ids") == [f["list"]]):
        problems.append(f"role limits: board detail doesn't report my limits: {b.get('my_own_cards_only')} {b.get('my_card_list_ids')}")

    # new cards: only in the allowed column
    st, mine = me.call("POST", f"/lists/{f['list']}/cards", {"title": "mine", "description": ""})
    expect("create a card in the allowed column", st, True, mine)
    st, d = me.call("POST", f"/lists/{f['list2']}/cards", {"title": "nope", "description": ""})
    expect("create a card in another column", st, False, d)
    st, d = me.call("POST", f"/lists/{f['list2']}/cards", {"title": "", "description": "", "template_id": f["template"]})
    expect("create from a template in another column", st, False, d)
    theirs2 = o.ok("POST", f"/lists/{f['list2']}/cards", {"title": "owner's, column two", "description": ""})["id"]
    st, d = me.call("POST", f"/cards/{theirs2}/duplicate")
    expect("duplicate a card into another column", st, False, d)
    st, d = me.call("POST", f"/boards/{f['board']}/recurrences", {"template_id": f["template"], "list_id": f["list2"], "freq": "daily", "every": 1, "at_time": "09:00", "enabled": False})
    expect("repeat cards into another column", st, False, d)
    st, d = me.call("POST", f"/boards/{f['board']}/recurrences", {"template_id": f["template"], "list_id": f["list"], "freq": "daily", "every": 1, "at_time": "09:00", "enabled": False})
    expect("repeat cards into the allowed column", st, True, d)
    mine = mine["id"]

    # someone else's card: no changes, but comments are fine
    theirs = o.ok("POST", f"/lists/{f['list']}/cards", {"title": "owner's", "description": ""})["id"]
    status, att = o.upload(f"/cards/{theirs}/attachments", "theirs.txt", b"x")
    def card_calls(c: str):
        return [
            ("rename", "PATCH", f"/cards/{c}", {"title": "changed"}),
            ("set the status", "PATCH", f"/cards/{c}", {"status_id": f["status"]}),
            ("set the due date", "PATCH", f"/cards/{c}", {"due_at": "2031-01-01T09:00:00Z"}),
            ("move", "POST", f"/cards/{c}/move", {"list_id": f["list2"], "index": 0}),
            ("set labels", "PUT", f"/cards/{c}/labels", {"ids": [f["label"]]}),
            ("assign", "PUT", f"/cards/{c}/assignees", {"ids": [me.id]}),
            ("set dependencies", "PUT", f"/cards/{c}/dependencies", {"ids": [f["card"]]}),
        ]
    for label, m, path, body in card_calls(theirs):
        st, d = me.call(m, path, body)
        expect(f"{label} someone else's card", st, False, d)
    st, d = me.upload(f"/cards/{theirs}/attachments", "x.txt", b"x")
    expect("attach a file to someone else's card", st, False, d)
    st, d = me.call("DELETE", f"/attachments/{att['id']}")
    expect("delete a file on someone else's card", st, False, d)
    st, d = me.call("POST", f"/cards/{theirs}/comments", {"body": "a comment"})
    expect("comment on someone else's card", st, True, d)
    st, d = me.call("DELETE", f"/cards/{theirs}")
    expect("archive someone else's card", st, False, d)
    o.ok("DELETE", f"/cards/{theirs}")
    st, d = me.call("POST", f"/cards/{theirs}/restore")
    expect("restore someone else's card", st, False, d)
    st, d = me.call("DELETE", f"/cards/{theirs}/permanent")
    expect("delete someone else's card", st, False, d)
    st, d = me.call("POST", f"/lists/{f['list']}/sort", {"by": "title"})
    expect("sort a whole column", st, False, d)

    # their own card: everything
    for label, m, path, body in card_calls(mine):
        st, d = me.call(m, path, body)
        expect(f"{label} their own card", st, True, d)
    st, d = me.upload(f"/cards/{mine}/attachments", "mine.txt", b"x")
    expect("attach a file to their own card", st, True, d)
    for label, m, path in (("archive", "DELETE", f"/cards/{mine}"), ("restore", "POST", f"/cards/{mine}/restore"),
                           ("archive again", "DELETE", f"/cards/{mine}"), ("delete", "DELETE", f"/cards/{mine}/permanent")):
        st, d = me.call(m, path)
        expect(f"{label} their own card", st, True, d)

    # taking the limits off restores the role's full rights
    o.ok("PATCH", f"/roles/{role['id']}", {"own_cards_only": False, "card_list_ids": None})
    st, d = me.call("POST", f"/lists/{f['list2']}/cards", {"title": "now allowed", "description": ""})
    expect("create in another column after the limit is lifted", st, True, d)
    st, d = me.call("PATCH", f"/cards/{theirs2}", {"title": "now allowed"})
    expect("edit someone else's card after the limit is lifted", st, True, d)
    return checked, problems

def getting_started_flow(w: World, f: dict):
    """New accounts no longer get a hidden "Getting started" board; the Help page replaces it."""
    expect, problems, count = checker("getting started")
    u = make_user(w.admin, "newbie")
    _, boards = u.call("GET", "/boards")
    expect("a new account starts with no boards", boards == [])
    st, _ = u.call("POST", "/me/tutorial")
    expect("the tutorial board endpoint is gone", st in (404, 405))
    # Tutorial boards that already exist (installs from before the Help page) stay out of a super admin's everyday views, but
    # Admin → Boards still lists them with a flag so they can be shown and managed. (They can't be created through the
    # API, so this only runs where an install has some.)
    me = w.admin.ok("GET", "/me")["id"]
    _, rows = w.admin.call("GET", "/admin/boards")
    foreign = [b for b in rows if b.get("is_tutorial") and not any(o.get("id") == me for o in b.get("owners", []))]
    if foreign:
        _, mine = w.admin.call("GET", "/boards")
        ids = {b["id"] for b in mine}
        expect("a super admin's board list leaves out other people's tutorial boards", not any(b["id"] in ids for b in foreign))
        _, hits = w.admin.call("GET", "/search?q=" + urllib.parse.quote(max(foreign[0]["name"].split(), key=len)))
        hit_boards = {b["id"] for b in (hits.get("boards") or [])}
        expect("search leaves them out too", not any(b["id"] in hit_boards for b in foreign))
        expect("Admin → Boards still lists them, flagged", all(b["is_tutorial"] for b in foreign))
        st, _ = w.admin.call("GET", f"/boards/{foreign[0]['id']}")
        expect("a super admin can still open one by its link", st == 200)
    return count[0], problems


def time_zone_flow(w: World, f: dict):
    """Each person's time zone and first day of the week; whole-day cards; the calendar feed follows the person's zone."""
    expect, problems, n = checker("time zone")
    o = w.people["owner"]
    me = o.ok("GET", "/me")
    expect("a new account has no time zone yet and weeks start on Monday", me["time_zone"] is None and me["week_start"] == 1)
    st, d = o.call("PATCH", "/me", {"time_zone": "Asia/Bangkok", "week_start": 0})
    expect("a real time zone and Sunday are accepted", st == 200 and d["time_zone"] == "Asia/Bangkok" and d["week_start"] == 0)
    st, d = o.call("PATCH", "/me", {"display_name": o.ok("GET", "/me")["display_name"]})
    expect("other changes leave them alone", st == 200 and d["time_zone"] == "Asia/Bangkok" and d["week_start"] == 0)
    st, _ = o.call("PATCH", "/me", {"time_zone": "Mars/Base"})
    expect("an unknown time zone is refused", st == 400)
    st, _ = o.call("PATCH", "/me", {"week_start": 2})
    expect("only Sunday or Monday", st == 400)
    expect("a refused change changed nothing", o.ok("GET", "/me")["time_zone"] == "Asia/Bangkok")
    # a card that starts and is due on the same day, both without a time (Bangkok: 10 March 2031)
    B = o.ok("POST", "/boards", {"name": "authz tz " + RUN, "description": "", "lists": ["L"]})
    D = o.ok("GET", f"/boards/{B['id']}")
    c = o.ok("POST", f"/lists/{D['lists'][0]['id']}/cards", {"title": "authz whole day"})["id"]
    st, _ = o.call("PATCH", f"/cards/{c}", {"start_at": "2031-03-09T17:00:00Z", "due_at": "2031-03-10T16:59:59.999Z"})
    expect("start and due on the same day, with no time, are fine", st == 200)
    st, _ = o.call("PATCH", f"/cards/{c}", {"start_at": "2031-03-10T10:00:00Z", "due_at": "2031-03-10T09:00:00Z"})
    expect("a start after its due is still refused", st == 400)
    o.ok("PATCH", f"/cards/{c}", {"start_at": "2031-03-09T17:00:00Z", "due_at": "2031-03-10T16:59:59.999Z"})
    url = o.ok("POST", "/me/calendar-feed")["url"]
    token = url.rsplit("/", 1)[1].removesuffix(".ics")
    o.ok("PUT", f"/cards/{c}/calendar", {"on": True})
    def ics() -> str:
        # the feed is read by calendar apps with just the link: no sign-in (and Client.call shortens bodies)
        with urllib.request.urlopen(f"{BASE}/api/calendar/{token}.ics", timeout=30) as r:
            return r.read().decode()
    text = ics()
    expect("in Bangkok it is an all-day event on 10 March", "DTSTART;VALUE=DATE:20310310" in text and "DTEND;VALUE=DATE:20310311" in text)
    o.ok("PATCH", "/me", {"time_zone": "Pacific/Honolulu"})
    text = ics()
    expect("in Honolulu the same card is not an all-day event", "VALUE=DATE:20310310" not in text and "DTSTART:20310309T170000Z" in text)
    o.ok("PATCH", "/me", {"time_zone": ""})
    expect("an empty time zone goes back to the server's", o.ok("GET", "/me")["time_zone"] is None)
    o.ok("PATCH", "/me", {"week_start": 1})
    o.ok("DELETE", "/me/calendar-feed")
    return n[0], problems


def recurring_dates_flow(w: World, f: dict):
    """Recurring cards: a start and due date on the schedule, the template's due date as the default, and the checks."""
    expect, problems, n = checker("recurring dates")
    o = w.people["owner"]
    B = o.ok("POST", "/boards", {"name": "authz recur " + RUN, "description": "", "lists": ["L"]})
    D = o.ok("GET", f"/boards/{B['id']}")
    L = D["lists"][0]["id"]
    tpl = o.ok("POST", f"/boards/{B['id']}/templates", {"name": "authz tpl", "title": "Report {dd/mm/yyyy} #{###}", "description": "Week {#}", "due_in_days": 3})["id"]
    rule = {"template_id": tpl, "list_id": L, "freq": "daily", "every": 1, "at_time": "08:30", "enabled": False}
    st, a = o.call("POST", f"/boards/{B['id']}/recurrences", rule)
    expect("a rule that says nothing about dates takes the template's due date at its own time",
           st == 200 and a["due_days"] == 3 and a["due_time"].startswith("08:30") and a["start_days"] is None and a["next_number"] == 1)
    st, b = o.call("POST", f"/boards/{B['id']}/recurrences", {**rule, "start_days": 0, "start_time": "09:00", "due_days": 2, "due_time": None, "next_number": 12})
    expect("its own start and due are kept (due with no time = the whole day)",
           st == 200 and b["start_days"] == 0 and b["start_time"].startswith("09:00") and b["due_days"] == 2 and b["due_time"] is None and b["next_number"] == 12)
    st, c = o.call("POST", f"/boards/{B['id']}/recurrences", {**rule, "due_days": None})
    expect("saying 'no due date' beats the template's", st == 200 and c["due_days"] is None and c["start_days"] is None)
    bad = lambda label, body: expect(label, o.call("POST", f"/boards/{B['id']}/recurrences", {**rule, **body})[0] == 400)
    bad("a due date before the start is refused", {"start_days": 5, "due_days": 2})
    bad("the same day with the due time before the start time is refused", {"start_days": 1, "start_time": "10:00", "due_days": 1, "due_time": "09:00"})
    bad("more than a year ahead is refused", {"due_days": 400})
    bad("a negative number of days is refused", {"start_days": -1})
    bad("a time that isn't one is refused", {"due_days": 1, "due_time": "25:00"})
    bad("the number has to be positive", {"next_number": 0})
    st, d = o.call("POST", f"/boards/{B['id']}/recurrences", {**rule, "start_days": 1, "start_time": "10:00", "due_days": 1, "due_time": "10:00"})
    expect("the same day, due at the start time, is fine", st == 200)
    st, e = o.call("PATCH", f"/recurrences/{b['id']}", {"due_days": None, "start_days": None})
    expect("clearing both removes their times too", st == 200 and e["due_days"] is None and e["start_time"] is None and e["due_time"] is None)
    st, g = o.call("PATCH", f"/recurrences/{b['id']}", {"every": 2})
    expect("changing something else keeps the dates (none here) and does not bring the template's back", st == 200 and g["due_days"] is None)
    st, h = o.call("PATCH", f"/recurrences/{a['id']}", {"due_days": 7, "due_time": "17:00"})
    expect("a due date can be changed later", st == 200 and h["due_days"] == 7 and h["due_time"].startswith("17:00"))
    return n[0], problems


def description_diff_flow(w: World, f: dict):
    """The card history shows what changed in the description, as changed lines; files and images by name only."""
    expect, problems, n = checker("description history")
    o, e = w.people["owner"], w.people["editor"]
    B = o.ok("POST", "/boards", {"name": "authz desc " + RUN, "description": "", "lists": ["L"]})
    D = o.ok("GET", f"/boards/{B['id']}")
    role = next(r["id"] for r in D["roles"] if r["name"] == "Editor")
    o.ok("POST", f"/boards/{B['id']}/members", {"user_id": e.id, "role_id": role})
    c = o.ok("POST", f"/lists/{D['lists'][0]['id']}/cards", {"title": "authz desc card"})["id"]
    # the timeline lists the newest first
    events = lambda who: [i for i in who.ok("GET", f"/cards/{c}/timeline") if i.get("kind") == "description"]
    o.ok("PATCH", f"/cards/{c}", {"description": "one\ntwo\nthree"})
    ev = events(o)
    expect("a first description gives one entry with its lines added", len(ev) == 1 and [x["s"] for x in ev[0]["data"]["diff"]] == ["one", "two", "three"] and all(x["k"] == "+" for x in ev[0]["data"]["diff"]))
    expect("the earlier text is never sent to the browser", "base" not in ev[0]["data"])
    o.ok("PATCH", f"/cards/{c}", {"description": "one\n2\nthree"})
    ev = events(o)
    expect("a quick second edit by the same person merges into the same entry", len(ev) == 1)
    expect("and the entry compares with the text before the first edit", [(x["k"], x["s"]) for x in ev[0]["data"]["diff"]] == [("+", "one"), ("+", "2"), ("+", "three")])
    e.ok("PATCH", f"/cards/{c}", {"description": "one\n2\nthree\nfour"})
    ev = events(o)
    expect("another person's edit is its own entry", len(ev) == 2)
    expect("showing just their change", [(x["k"], x["s"]) for x in ev[0]["data"]["diff"]] == [("+", "four")])
    o.ok("PATCH", f"/cards/{c}", {"description": "one\nthree\nfour"})
    ev = events(o)
    expect("a removed line is shown as removed", [(x["k"], x["s"]) for x in ev[0]["data"]["diff"]] == [("-", "2")])
    # a file or image is shown by its name, never as the file
    st, att = o.upload(f"/cards/{c}/attachments", "logo.png", b"\x89PNG\r\n\x1a\nfake", "image/png")
    expect("a file can be attached", st in (200, 201))
    fid = att["id"] if isinstance(att, dict) else None
    if fid:
        o.ok("PATCH", f"/cards/{c}", {"description": f"one\nthree\nfour\n![shot](/api/files/{fid})\nsee [the logo](/api/files/{fid})"})
        ev = events(o)
        lines = [x["s"] for x in ev[0]["data"]["diff"]]
        expect("an image and a file link show their file name", lines == ["[image: logo.png]", "see [file: logo.png]"] or lines[-2:] == ["[image: logo.png]", "see [file: logo.png]"])
        expect("and nothing else about the file (no link to it)", all("/api/files" not in x for x in lines))
    # a long text (more than 20 000 bytes) still merges quick edits against the text from before the first of them
    B2 = o.ok("POST", "/boards", {"name": "authz desc2 " + RUN, "description": "", "lists": ["L"]})
    D2 = o.ok("GET", f"/boards/{B2['id']}")
    c2 = o.ok("POST", f"/lists/{D2['lists'][0]['id']}/cards", {"title": "authz desc long"})["id"]
    o.ok("PATCH", f"/cards/{c2}", {"description": "x"})
    o.ok("PATCH", f"/cards/{c2}", {"description": "\n".join(chr(97 + i) * 5000 for i in range(5))})
    o.ok("PATCH", f"/cards/{c2}", {"description": "\n".join((chr(97 + i) * 5000 if i != 2 else "changed") for i in range(5))})
    ev2 = [i for i in o.ok("GET", f"/cards/{c2}/timeline") if i.get("kind") == "description"]
    d2 = ev2[0]["data"]["diff"] if len(ev2) == 1 else []
    expect("a long text still compares with the text from before the first quick edit (all five lines are new, one of them 'changed')",
           len(d2) == 5 and all(x["k"] == "+" for x in d2) and d2[2]["s"] == "changed")
    # a file id from another board reveals no file name
    if fid:
        o.ok("PATCH", f"/cards/{c2}", {"description": f"![sneaky](/api/files/{fid})"})
        ev2 = [i for i in o.ok("GET", f"/cards/{c2}/timeline") if i.get("kind") == "description"]
        text = json.dumps(ev2[0]["data"])
        expect("another board's file name is not revealed", "logo.png" not in text and "[image: sneaky]" in text)
    # a very long text is not compared, but the edit is still logged
    o.ok("PATCH", f"/cards/{c}", {"description": "\n".join(str(i) for i in range(3500))})
    ev = events(o)
    expect("a text too long to compare still gets its entry, without lines", len(ev) >= 3 and not ev[0]["data"].get("diff"))
    # a person who can't see the card sees no history of it
    x = w.people["outsider"]
    st, _ = x.call("GET", f"/cards/{c}/timeline")
    expect("an outsider can't read the history", st in (403, 404))
    return n[0], problems


def html_text_flow(w: World, f: dict):
    """HTML in descriptions and comments is stored as written, and plain-text places (search results, notification
    text) show it without the markup, so "<span style=...>" never reads as text there."""
    expect, problems, n = checker("html in text")
    o, e = w.people["owner"], w.people["editor"]
    B = o.ok("POST", "/boards", {"name": "authz html " + RUN, "description": "", "lists": ["L"]})
    D = o.ok("GET", f"/boards/{B['id']}")
    role = next(r["id"] for r in D["roles"] if r["name"] == "Editor")
    o.ok("POST", f"/boards/{B['id']}/members", {"user_id": e.id, "role_id": role})
    c = o.ok("POST", f"/lists/{D['lists'][0]['id']}/cards", {"title": "authz html card"})["id"]
    desc = 'zebrastripe <span style="color:#e03131">red</span> <mark>marked</mark> Vec<Uuid> <script>alert(1)</script>'
    o.ok("PATCH", f"/cards/{c}", {"description": desc})
    expect("the description is stored exactly as written", o.ok("GET", f"/cards/{c}")["card"]["description"] == desc)
    hit = next((h for h in o.ok("GET", "/search?q=zebrastripe")["cards"] if h["id"] == c), None)
    expect("search finds the card", hit is not None)
    if hit:
        sn = hit["snippet"]
        expect("the search snippet has no span/mark markup", "<span" not in sn and "<mark" not in sn and "</" not in sn.replace("</script>", ""))
        expect("the search snippet keeps the text and unknown tags (Vec<Uuid>)", "red" in sn and "marked" in sn and "Vec<Uuid>" in sn)
    # a mention in a comment: the notification text is plain
    cm = e.ok("POST", f"/cards/{c}/comments", {"body": f'@{o.name} look <span style="color:blue">here</span><br>now'})
    stored = [i for i in o.ok("GET", f"/cards/{c}/timeline") if i.get("type") == "comment"]
    expect("the comment is stored as written", any(i.get("body") == '@' + o.name + ' look <span style="color:blue">here</span><br>now' for i in stored))
    items = o.ok("GET", "/notifications")
    items = items.get("items", items) if isinstance(items, dict) else items
    mine = [i for i in items if i.get("card_id") == c and "snippet" in json.dumps(i.get("data") or {})]
    expect("a notification arrived for the mention", bool(mine))
    expect("its text has no markup", all("<span" not in json.dumps(i["data"]) and "<br" not in json.dumps(i["data"]) for i in mine))
    expect("its text reads normally", any("look here now" in json.dumps(i["data"]) for i in mine))
    return n[0], problems


def pk_add(client: Client, dev) -> int:
    """Registers `dev` as a passkey of `client` (needs the password it was made with); the status of the last step."""
    st, o = client.call("POST", "/me/passkeys/options", {"password": client.password})
    if st != 200:
        return st
    return client.call("POST", "/me/passkeys", {"challenge_id": o["challenge_id"], **dev.create(o["options"], BASE)})[0]


def pk_login(dev, **kw):
    """A passkey sign-in with a fresh client: (client, status, body)."""
    c = Client("pk-login")
    st, o = c.call("POST", "/auth/passkey/options", {})
    if st != 200:
        return c, st, o
    st, r = c.call("POST", "/auth/passkey/login", {"challenge_id": o["challenge_id"], **dev.get(o["options"], BASE, **kw)})
    return c, st, r


def passkeys_flow(w: World, f: dict):
    """Passkeys: adding one takes the password again; a passkey signs in without a username and counts as two factors;
    refused when the device wasn't unlocked, the challenge was used or is wrong, the counter went backwards, the site or
    the key differs; others can't touch yours; tokens can't reach them; an admin's two-factor reset removes them."""
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from softkey import Device, b64, unb64
    expect, problems, n = checker("passkeys")
    u = make_user(w.admin, "pk1")
    other = make_user(w.admin, "pk2")
    anon = lambda: Client("anon")

    def raw(method, path, body=None, origin=BASE):
        """A request with a chosen (or no) Origin header and no session."""
        headers = {"Content-Type": "application/json"}
        if origin is not None:
            headers["Origin"] = origin
        req = urllib.request.Request(BASE + "/api" + path, data=json.dumps(body if body is not None else {}).encode(), method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.status, parse(r.read())
        except urllib.error.HTTPError as e:
            return e.code, parse(e.read())

    def add(client, dev, **kw):
        st, o = client.call("POST", "/me/passkeys/options", {"password": client.password})
        if st != 200:
            return st, o, None
        cred = dev.create(o["options"], BASE, **kw)
        st2, r = client.call("POST", "/me/passkeys", {"challenge_id": o["challenge_id"], "name": kw.get("name_"), **cred})
        return st2, r, o

    def sign_in(dev, who=None, **kw):
        """A fresh session for whoever owns `dev`; returns (client, status, body, options)."""
        c = Client("pk-signin")
        st, o = c.call("POST", "/auth/passkey/options", {})
        if st != 200:
            return c, st, o, None
        st, r = c.call("POST", "/auth/passkey/login", {"challenge_id": o["challenge_id"], **dev.get(o["options"], BASE, **kw)})
        return c, st, r, o

    # ---- nobody signed in
    for method, path in [("GET", "/me/passkeys"), ("POST", "/me/passkeys/options"), ("POST", "/me/passkeys"), ("PATCH", f"/me/passkeys/{uuid_zero}"), ("DELETE", f"/me/passkeys/{uuid_zero}")]:
        st, _ = anon().call(method, path, {})
        expect(f"{method} {path} needs a sign-in", st == 401)
    st, x = raw("POST", "/auth/passkey/options", origin=None)
    expect("a sign-in ceremony can't start without an Origin", st == 400 and x.get("error") == "passkey_origin")
    st, x = raw("POST", "/auth/passkey/options", origin="https://evil.example")
    expect("nor from another site", st in (400, 403))
    st, x = raw("POST", "/auth/passkey/options")
    expect("it starts from the site's own origin", st == 200 and x["options"]["allowCredentials"] == [] and x["options"]["userVerification"] == "required")
    expect("the options name this site (no IP address)", x["options"]["rpId"] == urllib.parse.urlparse(BASE).hostname)

    # ---- adding
    st, x = u.call("POST", "/me/passkeys/options", {"password": "wrong-" + secrets.token_hex(3)})
    expect("adding a passkey needs the password again", st == 400 and x.get("error") == "invalid_credentials")
    st, x = u.call("POST", "/me/passkeys/options", {})
    expect("...not just any request", st == 400)
    st, o = u.call("POST", "/me/passkeys/options", {"password": u.password})
    expect("with the password the options come back", st == 200)
    opt = o["options"]
    expect("a discoverable passkey the person must unlock", opt["authenticatorSelection"] == {"residentKey": "required", "requireResidentKey": True, "userVerification": "required"})
    expect("ES256 only, no attestation", opt["pubKeyCredParams"] == [{"type": "public-key", "alg": -7}] and opt["attestation"] == "none")
    expect("the challenge is long and random", len(unb64(opt["challenge"])) == 32)
    expect("the account's name and a stable id", opt["user"]["name"] == u.name and unb64(opt["user"]["id"]) == bytes.fromhex(u.id.replace("-", "")))
    # refused ceremonies (each takes its challenge, so each starts anew)
    for label, kw in [("a device that wasn't unlocked", {"uv": False}), ("a different site", {"rp_id": "evil.example"}), ("another origin in the client data", {"client_origin": "https://evil.example"}),
                      ("a wrong challenge", {"challenge": b"\x01" * 32}), ("a get ceremony passed off as create", {"type_": "webauthn.get"}), ("a key that isn't ES256", {"alg": -257}), ("a cross-origin frame", {"cross_origin": True})]:
        d = Device()
        st, x, _ = add(u, d, **kw)
        expect(f"adding is refused for {label}", st == 400 and x.get("error") == "passkey_invalid")
    st, o2 = u.call("POST", "/me/passkeys/options", {"password": u.password})
    dev = Device()
    cred = dev.create(o2["options"], BASE)
    st, x = u.call("POST", "/me/passkeys", {"challenge_id": o2["challenge_id"], "name": "  Work   laptop  ", **cred})
    expect("a good passkey is added", st == 200 and x["name"] == "Work laptop")
    pk_id = x["id"]
    st, x = u.call("POST", "/me/passkeys", {"challenge_id": o2["challenge_id"], "name": "again", **cred})
    expect("a challenge works once", st == 400 and x.get("error") == "passkey_challenge_expired")
    lst = u.ok("GET", "/me/passkeys")
    expect("it is listed with its name, never its key", len(lst) == 1 and lst[0]["name"] == "Work laptop" and "public_key" not in json.dumps(lst) and "credential" not in json.dumps(lst))
    # somebody else's challenge, and somebody else's ceremony
    st, oo = other.call("POST", "/me/passkeys/options", {"password": other.password})
    d3 = Device()
    st, x = u.call("POST", "/me/passkeys", {"challenge_id": oo["challenge_id"], **d3.create(oo["options"], BASE)})
    expect("one account can't finish another's ceremony", st == 400 and x.get("error") == "passkey_challenge_expired")
    st, x, _ = add(other, Device(credential_id=dev.id))
    expect("a credential can belong to one account only", st == 409 and x.get("error") == "passkey_exists")
    expect("others never see my passkeys", other.ok("GET", "/me/passkeys") == [])
    # ---- others can't touch it
    st, _ = other.call("PATCH", f"/me/passkeys/{pk_id}", {"name": "mine now"})
    expect("another account can't rename it", st == 404)
    st, _ = other.call("DELETE", f"/me/passkeys/{pk_id}", {"password": other.password})
    expect("nor remove it", st == 404)
    expect("it is still there", len(u.ok("GET", "/me/passkeys")) == 1)
    expect("renaming my own works", u.call("PATCH", f"/me/passkeys/{pk_id}", {"name": "Laptop"})[0] == 200 and u.ok("GET", "/me/passkeys")[0]["name"] == "Laptop")
    expect("an empty name is refused", u.call("PATCH", f"/me/passkeys/{pk_id}", {"name": "   "})[0] == 400)
    # ---- signing in
    c, st, x, o = sign_in(dev)
    expect("a passkey signs in without a username", st == 200 and x["id"] == u.id)
    expect("and the session works", c.call("GET", "/me")[0] == 200 and c.call("GET", "/boards")[0] == 200)
    entries = w.admin.ok("GET", "/admin/audit")["entries"]
    expect("the activity log says it was a passkey", any(e["kind"] == "sign_in" and e["actor_id"] == u.id and (e.get("data") or {}).get("method") == "passkey" for e in entries))
    c2 = Client("pk-replay")
    st, o = c2.call("POST", "/auth/passkey/options", {})
    body = {"challenge_id": o["challenge_id"], **dev.get(o["options"], BASE)}
    expect("first use of a challenge signs in", c2.call("POST", "/auth/passkey/login", body)[0] == 200)
    st, x = Client("pk-replay2").call("POST", "/auth/passkey/login", body)
    expect("replaying the same answer is refused", st == 400 and x.get("error") == "passkey_challenge_expired")
    # refusals: all look the same from outside. Ten failures in a row lock one passkey for a while (also tested), so a good
    # sign-in every few attempts keeps these checks apart.
    last = dev.counter  # the counter the server has stored for this passkey

    def good():
        nonlocal last
        _, st2, x2, _ = sign_in(dev)
        last = dev.counter
        return st2 == 200

    wrong = [("a device that wasn't unlocked", {"uv": False}), ("no user presence", {"up": False}), ("another site", {"rp_id": "evil.example"}),
             ("another origin in the client data", {"client_origin": "https://evil.example"}), ("a signature over another challenge", {"challenge": b"\x02" * 32}),
             ("the other user's handle", {"user_handle": bytes.fromhex(other.id.replace("-", ""))}), ("no user handle", {"user_handle": b""}),
             ("a create ceremony passed off as get", {"type_": "webauthn.create"}), ("a counter that did not go up", "same")]
    for i, (label, kw) in enumerate(wrong):
        if kw == "same":
            kw = {"count": last}
        _, st, x, _ = sign_in(dev, **kw)
        expect(f"sign-in is refused for {label}", st == 401 and x.get("error") == "passkey_failed")
        if i % 4 == 3:
            expect("a good sign-in still works in between", good())
    fake = Device(credential_id=dev.id)  # the same credential id, another key
    _, st, x, _ = sign_in(fake)
    expect("a different key under the same credential id is refused", st == 401 and x.get("error") == "passkey_failed")
    _, st, x, _ = sign_in(Device())
    expect("an unknown passkey is refused", st == 401 and x.get("error") == "passkey_failed")
    st, x = Client("pk-x").call("POST", "/auth/passkey/login", {"challenge_id": str(uuid_zero), "id": "AAAA", "response": {"clientDataJSON": "AAAA", "authenticatorData": "AAAA", "signature": "AAAA", "userHandle": None}})
    expect("a challenge nobody issued is refused", st == 400 and x.get("error") == "passkey_challenge_expired")
    entries = w.admin.ok("GET", "/admin/audit")["entries"]
    expect("a copied passkey (counter) is written to the activity log", any(e["kind"] == "passkey_clone_suspected" and e["target_id"] == u.id for e in entries))
    # the counter after the refusals still lets the real device in
    _, st, x, _ = sign_in(dev, count=dev.counter + 5)
    expect("the real device still signs in after refused attempts", st == 200)
    last = dev.counter
    for _ in range(10):
        sign_in(dev, uv=False)
    _, st, x, _ = sign_in(dev)
    expect("ten failures in a row lock that passkey for a while, even for the real device", st == 429)
    # a lock-out must not stay on the shared test passkey: give the user a fresh one
    dev = Device()
    expect("(a new passkey for the rest of the checks)", add(u, dev)[0] == 200)
    pk_id = next(p["id"] for p in u.ok("GET", "/me/passkeys") if p["name"] == "Passkey" and p["id"] != pk_id)
    # synced passkeys keep the counter at 0
    sd = Device(synced=True)
    st, x, _ = add(u, sd)
    expect("a synced passkey can be added", st == 200)
    _, st, x, _ = sign_in(sd, count=0)
    expect("0 -> 0 is fine for a synced passkey", st == 200)
    _, st, x, _ = sign_in(sd, count=0)
    expect("...again", st == 200)
    expect("the list marks it as synced", any(p["synced"] for p in u.ok("GET", "/me/passkeys")))

    # ---- what a passkey session may do
    # The policy applies to every password session, the admin's too, so a super admin who signs in with a passkey turns it on
    # and off (a passkey session is exempt: it was two factors).
    boss = make_user(w.admin, "pkboss")
    w.admin.ok("PATCH", f"/admin/users/{boss.id}", {"is_super_admin": True})
    boss_dev = Device()
    expect("a second super admin can add a passkey", add(boss, boss_dev)[0] == 200)
    admin, st, _, _ = sign_in(boss_dev)
    expect("and sign in with it", st == 200)
    try:
        admin.ok("PUT", "/admin/security", {"require_2fa": True})
        pw_session = login(u.name, u.password)
        st, x = pw_session.call("GET", "/boards")
        expect("with two-factor required, a password session without a code is stopped", st == 403 and x.get("error") == "two_factor_required")
        c, st, _, _ = sign_in(dev)
        expect("a passkey session is not: the passkey was two factors", st == 200 and c.call("GET", "/boards")[0] == 200)
        expect("...and the app is told there is nothing to set up", c.ok("GET", "/me")["require_2fa"] is False)
        expect("a password session is still told to set it up", pw_session.ok("GET", "/me")["require_2fa"] is True)
        # answers that carry the caller's own account must agree (the app stores them as "me")
        st, x = c.call("PATCH", "/me", {"time_zone": "Asia/Bangkok"})
        expect("a passkey session's PATCH /me still says nothing to set up", st == 200 and x["require_2fa"] is False)
        st, x = pw_session.call("PATCH", "/me", {"time_zone": "Asia/Bangkok"})
        expect("a password session's PATCH /me still says to set it up", st == 200 and x["require_2fa"] is True)
        st, x = c.upload("/me/avatar", "a.png", base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), "image/png")
        expect("so does uploading an avatar", st == 200 and x["require_2fa"] is False)
        st, x = c.call("DELETE", "/me/avatar")
        expect("and removing it", st == 200 and x["require_2fa"] is False)
    finally:
        admin.ok("PUT", "/admin/security", {"require_2fa": False})
    # an admin-set password and a deactivation end the person's sessions, so these use one more account
    v = make_user(w.admin, "pk3")
    vd = Device()
    expect("a third account adds a passkey", add(v, vd)[0] == 200)
    admin.ok("POST", f"/admin/users/{v.id}/password", {"password": "Reset-" + secrets.token_hex(8)})
    c, st, _, _ = sign_in(vd)
    expect("after an admin-set password a passkey session must still replace it", st == 200 and c.call("GET", "/me")[0] == 200 and c.call("GET", "/boards")[0] == 403)
    admin.ok("PATCH", f"/admin/users/{v.id}", {"is_active": False})
    _, st, x, _ = sign_in(vd)
    expect("a deactivated account can't sign in with a passkey", st == 401 and x.get("error") == "passkey_failed")
    admin.ok("PATCH", f"/admin/users/{v.id}", {"is_active": True})
    _, st, x, _ = sign_in(vd)
    expect("...and can again once reactivated", st == 200)
    admin.ok("DELETE", f"/admin/users/{v.id}")
    _, st, x, _ = sign_in(vd)
    expect("a deleted account can't sign in with a passkey", st == 401 and x.get("error") == "passkey_failed")

    # ---- tokens, limits, removing, the admin's reset
    users = w.admin.ok("GET", "/admin/users")
    mine = next(x for x in users if x["id"] == u.id)
    expect("the admin's user list says how many passkeys someone has", mine["passkey_count"] == 3)
    for i in range(10):
        add(other, Device())
    st, x, _ = add(other, Device())
    expect("ten passkeys at most", st == 400 and x.get("error") == "too_many_passkeys")
    expect("a normal user can't reset two-factor for someone else", other.call("DELETE", f"/admin/users/{u.id}/2fa")[0] == 403)
    st, x = u.call("DELETE", f"/me/passkeys/{pk_id}", {"password": "wrong-" + secrets.token_hex(3)})
    expect("removing a passkey needs the password", st == 400 and x.get("error") == "invalid_credentials")
    st, _ = u.call("DELETE", f"/me/passkeys/{pk_id}", {"password": u.password})
    expect("with the password it is removed", st == 200 and len(u.ok("GET", "/me/passkeys")) == 2)
    _, st, x, _ = sign_in(dev)
    expect("a removed passkey no longer signs in", st == 401 and x.get("error") == "passkey_failed")
    entries = w.admin.ok("GET", "/admin/audit")["entries"]
    expect("adding and removing are in the activity log", any(e["kind"] == "passkey_added" and e["actor_id"] == u.id for e in entries) and any(e["kind"] == "passkey_removed" and e["actor_id"] == u.id for e in entries))
    admin.ok("DELETE", f"/admin/users/{u.id}/2fa")
    expect("an admin's two-factor reset removes the passkeys too", u.ok("GET", "/me/passkeys") == [])
    _, st, x, _ = sign_in(sd, count=0)
    expect("...so they no longer sign in", st == 401)
    return n[0], problems


def calendar_filters_flow(w: World, f: dict):
    """The all-boards calendar carries what its filters need: owner, whether I'm on the board, and the people on a card."""
    expect, problems, n = checker("calendar filters")
    o, e, x = w.people["owner"], w.people["editor"], w.people["outsider"]
    B = o.ok("POST", "/boards", {"name": "authz calfilter " + RUN, "description": "", "lists": ["L"]})
    D = o.ok("GET", f"/boards/{B['id']}")
    role = next(r["id"] for r in D["roles"] if r["name"] == "Editor")
    o.ok("POST", f"/boards/{B['id']}/members", {"user_id": e.id, "role_id": role})
    c = o.ok("POST", f"/lists/{D['lists'][0]['id']}/cards", {"title": "authz calfilter card"})["id"]
    o.ok("PATCH", f"/cards/{c}", {"due_at": "2031-03-10T09:00:00Z", "owner_id": o.id})
    o.ok("PUT", f"/cards/{c}/assignees", {"ids": [e.id]})
    q = "/calendar?from=2031-03-01T00:00:00Z&to=2031-04-01T00:00:00Z"
    find = lambda who: next((i for i in who.ok("GET", q) if i["id"] == c), None)
    mine, theirs, admin = find(o), find(e), w.admin.ok("GET", q)
    expect("a member sees the card with its owner", mine is not None and mine["owner_id"] == o.id)
    expect("a member is marked as one", mine is not None and mine["is_member"] is True and theirs is not None and theirs["is_member"] is True)
    expect("people lists the owner and the assignee, shaped like board members",
           mine is not None and {p["user_id"] for p in mine["people"]} == {o.id, e.id} and all({"display_name", "username", "avatar_color"} <= set(p) for p in mine["people"]))
    adm_item = next((i for i in admin if i["id"] == c), None)
    expect("a super admin who isn't on the board sees it, marked as not a member", adm_item is not None and adm_item["is_member"] is False)
    expect("an outsider gets neither the card nor its people", find(x) is None and "authz calfilter" not in json.dumps(x.ok("GET", q)))
    o.ok("DELETE", f"/boards/{B['id']}")
    o.ok("DELETE", f"/boards/{B['id']}/permanent")
    return n[0], problems


def checker(topic: str):
    problems, count = [], [0]

    def expect(label: str, ok: bool):
        count[0] += 1
        if not ok:
            problems.append(f"{topic}: {label}")
    return expect, problems, count


def departments_flow(w: World, f: dict):
    expect, problems, n = checker("departments")
    a, o, v = w.admin, w.people["owner"], w.people["viewer"]
    name = "authz Sales " + RUN
    d = a.ok("POST", "/admin/departments", {"name": name, "color": "#2f5bd3"})["id"]
    st, e = a.call("POST", "/admin/departments", {"name": name.upper()})
    expect(f"names are unique, ignoring case ({st} {e})", st == 409 and (e or {}).get("error") == "department_exists")
    expect("a colour must be a colour", a.call("PATCH", f"/admin/departments/{d}", {"color": "red; x"})[0] == 400)
    a.ok("PUT", f"/admin/departments/{d}/members", {"add": [v.id]})
    expect("the person is in it", next(u for u in a.ok("GET", "/admin/users") if u["id"] == v.id)["department_id"] == d)
    expect("the directory shows it", next(u for u in o.ok("GET", "/users") if u["id"] == v.id).get("department_id") == d)
    expect("board members show it", next(m for m in o.ok("GET", f"/boards/{f['board']}")["members"] if m["user_id"] == v.id).get("department_id") == d)
    expect("the list counts people", next(x for x in v.ok("GET", "/departments") if x["id"] == d)["members"] == 1)
    v.call("PATCH", "/me", {"department_id": None})
    expect("people can't change their own", v.ok("GET", "/me")["department_id"] == d)
    expect("an unknown department is refused", a.call("PATCH", f"/admin/users/{v.id}", {"department_id": "00000000-0000-0000-0000-000000000000"})[0] == 400)
    a.ok("PATCH", f"/admin/users/{v.id}", {"department_id": None})
    expect("an admin can take them out", v.ok("GET", "/me")["department_id"] is None)
    a.ok("PATCH", f"/admin/users/{v.id}", {"department_id": d})
    a.ok("DELETE", f"/admin/departments/{d}")
    expect("deleting it leaves people without one", v.ok("GET", "/me")["department_id"] is None)
    return n[0], problems


def time_flow(w: World, f: dict):
    expect, problems, n = checker("time")
    o, e, c, v = w.people["owner"], w.people["editor"], w.people["commenter"], w.people["viewer"]
    card, card2 = f["card"], f["card2"]
    e.call("POST", "/me/timer/stop", {})
    r = e.ok("POST", f"/cards/{card}/time/start")
    expect("a timer starts", e.ok("GET", "/me/timer")["running"]["card_id"] == card)
    r = e.ok("POST", f"/cards/{card2}/time/start")
    expect("starting another stops the first (one runs at a time)", r["stopped"] and r["stopped"]["card_id"] == card and e.ok("GET", "/me/timer")["running"]["card_id"] == card2)
    expect("its time was logged", any(x["ended_at"] and x["user_id"] == e.id for x in e.ok("GET", f"/cards/{card}/time")["entries"]))
    st, r = e.call("POST", "/me/timer/stop", {"minutes": 45, "note": "real time"})
    expect(f"stop, correcting the time ({st} {r})", st == 200 and r["minutes"] == 45)
    expect("nothing runs after stopping", e.ok("GET", "/me/timer")["running"] is None)
    expect("stopping twice is refused", e.call("POST", "/me/timer/stop", {})[0] == 400)
    expect("a commenter can't log time", c.call("POST", f"/cards/{card}/time", {"minutes": 5})[0] == 403)
    expect("nor start a timer", c.call("POST", f"/cards/{card}/time/start")[0] == 403)
    for bad in (0, -5, 7 * 24 * 60 + 1):
        expect(f"{bad} minutes is refused", e.call("POST", f"/cards/{card}/time", {"minutes": bad})[0] == 400)
    entry = e.ok("POST", f"/cards/{card2}/time", {"minutes": 30, "note": "mine"})["id"]
    expect("the card counts it", next(k for k in o.ok("GET", f"/boards/{f['board']}")["cards"] if k["id"] == card2)["time_minutes"] >= 75)
    expect("someone else's entry can't be changed", v.call("PATCH", f"/time/{entry}", {"note": "x"})[0] == 403)
    expect("its owner can change it", e.call("PATCH", f"/time/{entry}", {"minutes": 40})[0] == 200)
    expect("a board manager can fix it", o.call("PATCH", f"/time/{entry}", {"note": "fixed"})[0] == 200)
    expect("the estimate needs time.estimate", c.call("PATCH", f"/cards/{card2}", {"estimate_minutes": 60})[0] == 403)
    o.ok("PATCH", f"/cards/{card2}", {"estimate_minutes": 60})
    t = v.ok("GET", f"/cards/{card2}/time")
    expect("a viewer sees the total and estimate", t["estimate_minutes"] == 60 and t["total_minutes"] >= 85 and not t["can_log"])
    csv = o.download(f"/boards/{f['board']}/export?format=csv").decode("utf-8-sig")
    expect("the CSV export has the time columns", "Time logged (hours)" in csv.splitlines()[0])
    a = o.ok("GET", f"/boards/{f['board']}/analytics?days=30")
    expect("analytics shows logged time", a.get("time", {}).get("total_minutes", 0) >= 85)
    # a timer stops when its owner leaves the board
    x = w.extra
    if o.call("POST", f"/boards/{f['board']}/members", {"user_id": x.id, "role_id": f["role_editor"]})[0] == 409:
        o.ok("PATCH", f"/boards/{f['board']}/members/{x.id}", {"role_id": f["role_editor"]})
    x.call("POST", "/me/timer/stop", {})
    x.ok("POST", f"/cards/{card}/time/start")
    o.ok("DELETE", f"/boards/{f['board']}/members/{x.id}")
    expect("leaving the board stops your timer there", x.ok("GET", "/me/timer")["running"] is None)
    o.ok("POST", f"/boards/{f['board']}/members", {"user_id": x.id, "role_id": f["role_viewer"]})
    # public links don't show it
    token = o.ok("PUT", f"/boards/{f['board']}/share", {"enabled": True})["url"].rsplit("/p/", 1)[1]
    pub = Client("anon").ok("GET", f"/public/{token}")
    expect("a public link shows no time tracking", all(k.get("time_minutes", 0) == 0 and k.get("estimate_minutes") is None for k in pub["cards"]))
    o.ok("PUT", f"/boards/{f['board']}/share", {"enabled": False})
    e.ok("DELETE", f"/time/{entry}")
    return n[0], problems


def time_perms_flow(w: World, f: dict):
    """Timesheet permissions: time.view, time.log, time.estimate, time.manage."""
    import datetime as dt
    expect, problems, n = checker("time permissions")
    o, e, x = w.people["owner"], w.people["editor"], w.extra
    board, card, card2 = f["board"], f["card"], f["card2"]
    d = o.ok("GET", f"/boards/{board}")
    groups = dict((g, p) for g, p in d["permission_groups"])
    expect("the role editor has a Timesheet group", groups.get("time") == ["time.view", "time.log", "time.estimate", "time.manage"] and "time.log" not in groups.get("cards", []))
    roles = {r["name"]: r for r in d["roles"]}
    expect("every default role may see the timesheet", all("time.view" in roles[r]["permissions"] for r in ("Editor", "Commenter", "Viewer")))
    expect("editors may set estimates but not fix others' time", "time.estimate" in roles["Editor"]["permissions"] and "time.manage" not in roles["Editor"]["permissions"])
    role = o.ok("POST", f"/boards/{board}/roles", {"name": "authz time " + secrets.token_hex(2), "permissions": ["time.log"]})["id"]
    if o.call("PATCH", f"/boards/{board}/members/{x.id}", {"role_id": role})[0] != 200:
        o.ok("POST", f"/boards/{board}/members", {"user_id": x.id, "role_id": role})
    x.call("POST", "/me/timer/stop", {})
    theirs = e.ok("POST", f"/cards/{card2}/time", {"minutes": 20, "note": "editor's"})["id"]
    mine = x.ok("POST", f"/cards/{card2}/time", {"minutes": 10, "note": "mine"})["id"]
    t = x.ok("GET", f"/cards/{card2}/time")
    expect("without time.view only your own entries are listed", t["can_view_all"] is False and {i["id"] for i in t["entries"]} == {mine})
    expect("the total still counts everyone's", t["total_minutes"] >= 30)
    expect("an editor sees everyone's", {theirs, mine} <= {i["id"] for i in e.ok("GET", f"/cards/{card2}/time")["entries"]})
    expect("your own entry can be fixed", x.call("PATCH", f"/time/{mine}", {"minutes": 15, "note": "fixed"})[0] == 200)
    day = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=2)).replace(microsecond=0).isoformat()
    expect("and moved to another day", x.call("PATCH", f"/time/{mine}", {"started_at": day})[0] == 200)
    moved = next(i for i in e.ok("GET", f"/cards/{card2}/time")["entries"] if i["id"] == mine)
    expect("the change is kept", moved["minutes"] == 15 and moved["note"] == "fixed" and moved["started_at"][:10] == day[:10])
    future = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=5)).isoformat()
    expect("a day in the future is refused", x.call("PATCH", f"/time/{mine}", {"started_at": future})[0] == 400)
    expect("someone else's entry can't be fixed without time.manage", x.call("PATCH", f"/time/{theirs}", {"note": "x"})[0] == 403)
    expect("nor deleted", x.call("DELETE", f"/time/{theirs}")[0] == 403)
    expect("an editor can't fix others' either", e.call("PATCH", f"/time/{mine}", {"note": "x"})[0] == 403)
    o.ok("PATCH", f"/roles/{role}", {"permissions": ["time.log", "analytics.view"]})
    people = x.ok("GET", f"/boards/{board}/analytics?days=30")["time"]["people"]
    expect("without time.view, Analytics shows only your own time per person", [p["user_id"] for p in people] == [x.id])
    expect("with it, everyone's", len(o.ok("GET", f"/boards/{board}/analytics?days=30")["time"]["people"]) >= 2)
    o.ok("PATCH", f"/roles/{role}", {"permissions": ["time.log"]})
    expect("the estimate needs time.estimate", x.call("PATCH", f"/cards/{card2}", {"estimate_minutes": 90})[0] == 403)
    expect("time.log doesn't open the timesheet's estimate", x.ok("GET", f"/cards/{card2}/time")["can_estimate"] is False)
    o.ok("PATCH", f"/roles/{role}", {"permissions": ["time.log", "time.estimate", "time.manage"]})
    expect("time.estimate allows the estimate without card editing", x.call("PATCH", f"/cards/{card2}", {"estimate_minutes": 90})[0] == 200)
    expect("but not the title", x.call("PATCH", f"/cards/{card2}", {"title": "nope"})[0] == 403)
    expect("time.manage fixes anyone's entry", x.call("PATCH", f"/time/{theirs}", {"note": "fixed by manager"})[0] == 200)
    t = x.ok("GET", f"/cards/{card2}/time")
    expect("and reports it", t["can_manage"] is True and t["can_estimate"] is True)
    expect("and deletes it", x.call("DELETE", f"/time/{theirs}")[0] == 200)
    # "own cards only" narrows the estimate to cards the member owns
    o.ok("PATCH", f"/roles/{role}", {"own_cards_only": True})
    expect("an own-cards-only role can't set others' estimates", x.call("PATCH", f"/cards/{card}", {"estimate_minutes": 30})[0] == 403)
    expect("and the timesheet says so", x.ok("GET", f"/cards/{card}/time")["can_estimate"] is False)
    o.ok("PATCH", f"/cards/{card2}", {"estimate_minutes": 60})
    x.ok("DELETE", f"/time/{mine}")
    o.ok("PATCH", f"/boards/{board}/members/{x.id}", {"role_id": f["role_viewer"]})
    o.ok("DELETE", f"/roles/{role}")
    return n[0], problems


def analytics_flow(w: World, f: dict):
    """Customisable Analytics: the shared dashboard (analytics.manage), personal charts, and the chart query."""
    expect, problems, n = checker("analytics")
    o, x, out = w.people["owner"], w.extra, w.people["outsider"]
    board, card, card2 = f["board"], f["card"], f["card2"]
    d = o.ok("GET", f"/boards/{board}")
    groups = dict((g, p) for g, p in d["permission_groups"])
    expect("the role editor lists Manage analytics", "analytics.manage" in groups.get("board", []))
    roles = {r["name"]: r for r in d["roles"]}
    expect("Owner and Admin may arrange it, Editor may not", "analytics.manage" in roles["Owner"]["permissions"] and "analytics.manage" in roles["Admin"]["permissions"] and "analytics.manage" not in roles["Editor"]["permissions"])
    base = f"/boards/{board}/analytics"
    o.call("DELETE", base + "/dashboard")
    dash = o.ok("GET", base + "/dashboard")
    expect("a board starts with the built-in layout", dash["customized"] is False and len(dash["board"]) >= 15 and dash["mine"] == [] and dash["can_manage"] is True)

    role = o.ok("POST", f"/boards/{board}/roles", {"name": "authz analytics " + secrets.token_hex(2), "permissions": ["analytics.view", "time.log"]})["id"]
    if o.call("PATCH", f"/boards/{board}/members/{x.id}", {"role_id": role})[0] != 200:
        o.ok("POST", f"/boards/{board}/members", {"user_id": x.id, "role_id": role})
    xd = x.ok("GET", base + "/dashboard")
    expect("View analytics alone can't arrange the board's dashboard", xd["can_manage"] is False)
    custom = {"id": "c-1", "width": "half", "title": "By column", "spec": {"measure": "cards", "set": "open", "group": "column", "chart": "bar"}}
    expect("so saving it is refused", x.call("PUT", base + "/dashboard", {"items": [custom]})[0] == 403)
    expect("and so is resetting it", x.call("DELETE", base + "/dashboard")[0] == 403)
    mine = {"id": "c-mine", "width": "full", "title": "Mine", "spec": {"measure": "cards", "set": "all", "group": "priority", "chart": "donut"}}
    st, r = x.call("PUT", base + "/dashboard/mine", {"items": [mine]})
    expect("but personal charts can be saved", st == 200 and [i["id"] for i in r["mine"]] == ["c-mine"])
    expect("and only their owner sees them", o.ok("GET", base + "/dashboard")["mine"] == [] and len(x.ok("GET", base + "/dashboard")["mine"]) == 1)
    st, r = o.call("PUT", base + "/dashboard", {"items": [{"id": "b-kpis", "width": "half", "builtin": "kpis"}, custom]})
    expect("Manage analytics arranges the shared dashboard", st == 200 and r["customized"] is True)
    xs = x.ok("GET", base + "/dashboard")
    expect("everyone sees the shared one", [i["id"] for i in xs["board"]] == ["b-kpis", "c-1"])
    expect("the number tiles are always full width", xs["board"][0]["width"] == "full")

    def bad(label, items, who=o, path="/dashboard"):
        st, _ = who.call("PUT", base + path, {"items": items})
        expect(label, 400 <= st < 500)
    k = {"id": "a", "width": "half", "builtin": "kpis"}
    bad("the same ready-made chart twice is refused", [k, dict(k, id="b")])
    bad("so is an unknown kind of chart", [{"id": "a", "width": "half", "builtin": "nope"}])
    bad("an unknown measure", [{"id": "a", "width": "half", "spec": {"measure": "secrets", "group": "column", "chart": "bar"}}])
    bad("a donut that would count cards twice", [{"id": "a", "width": "half", "spec": {"measure": "cards", "group": "label", "chart": "donut"}}])
    bad("average lead times stacked into split bars", [{"id": "a", "width": "half", "spec": {"measure": "lead_time", "group": "column", "split": "label", "chart": "bar"}}])
    bad("a line without a time axis", [{"id": "a", "width": "half", "spec": {"measure": "cards", "group": "column", "chart": "line"}}])
    bad("time-only groupings for card counts", [{"id": "a", "width": "half", "spec": {"measure": "cards", "group": "person", "chart": "bar"}}])
    bad("too many charts", [dict(custom, id=f"c{i}") for i in range(31)])
    bad("too many personal charts", [dict(custom, id=f"c{i}") for i in range(21)], who=x, path="/dashboard/mine")
    bad("both a ready-made chart and a spec", [dict(custom, builtin="kpis")])
    bad("duplicate ids", [custom, custom])

    q = lambda who, spec, days=90: who.call("POST", base + "/query", {"spec": spec, "days": days})
    a = o.ok("GET", f"/boards/{board}/analytics?days=90")
    st, r = q(o, {"measure": "cards", "set": "open", "group": "column", "chart": "bar"})
    expect("the chart query answers", st == 200)
    expect("open cards by column add up to the Open tile", st == 200 and round(sum(row["value"] for row in r["rows"])) == a["overview"]["open"])
    expect("and name the columns", st == 200 and all(g.get("name") for g in r["groups"]))
    st, r = q(o, {"measure": "cards", "set": "created", "group": "created", "bucket": "week", "chart": "line"}, days=30)
    expect("a time axis covers the whole period", st == 200 and len(r["groups"]) >= 4)
    expect("an editor without View analytics can't query", q(w.people["editor"], {"measure": "cards", "group": "column", "chart": "bar"})[0] == 403)
    expect("nor can someone outside the board", q(out, {"measure": "cards", "group": "column", "chart": "bar"})[0] in (403, 404))
    expect("a broken spec is refused", 400 <= q(o, {"measure": "cards", "group": "column"})[0] < 500)

    # time per person follows time.view: without it, other people's time folds into one bucket
    x.call("POST", "/me/timer/stop", {})
    e1 = o.ok("POST", f"/cards/{card2}/time", {"minutes": 25, "note": "owner's"})["id"]
    e2 = x.ok("POST", f"/cards/{card2}/time", {"minutes": 10, "note": "mine"})["id"]
    spec = {"measure": "time", "group": "person", "chart": "bar"}
    st, r = q(x, spec)
    keys = {g["key"] for g in r["groups"]} if st == 200 else set()
    expect("without time.view, time per person shows only your own", st == 200 and keys <= {x.id, None} and x.id in keys and o.id not in keys)
    expect("the others are still counted together", st == 200 and r["time_others"] is True and any(row["k1"] is None and row["value"] >= 25 for row in r["rows"]))
    st, r = q(x, {"measure": "time", "group": "column", "split": "person", "chart": "stacked"})
    expect("also when split by person", st == 200 and o.id not in {g["key"] for g in (r["splits"] or [])})
    st, r = q(o, spec)
    expect("with time.view, everyone's", st == 200 and {x.id, o.id} <= {g["key"] for g in r["groups"]} and r["time_others"] is False)

    # filters only ever use this board's own columns, statuses, labels
    foreign = out.ok("POST", f"/boards/{f['x_board']}/labels", {"name": "authz foreign", "color": "#ef4444"})["id"]
    st, r = q(o, {"measure": "cards", "set": "all", "group": "column", "chart": "bar", "filters": {"labels": [foreign]}})
    expect("another board's label in a filter matches nothing", st == 200 and r["rows"] == [] and r["filters_gone"] is True)
    st, r = q(o, {"measure": "cards", "set": "all", "group": "column", "chart": "bar", "filters": {"labels": [foreign], "priorities": [0, 1, 2, 3]}})
    expect("and is dropped next to valid filters", st == 200 and r["filters_dropped"] is True and r["filters_gone"] is False and len(r["rows"]) > 0)
    expect("a priority outside 0-3 is refused", q(o, {"measure": "cards", "group": "column", "chart": "bar", "filters": {"priorities": [9]}})[0] == 400)

    st, r = o.call("DELETE", base + "/dashboard")
    expect("resetting brings back the built-in layout", st == 200 and r["customized"] is False and len(r["board"]) >= 15)
    expect("and leaves personal charts alone", len(x.ok("GET", base + "/dashboard")["mine"]) == 1)
    x.ok("PUT", base + "/dashboard/mine", {"items": []})
    o.ok("DELETE", f"/time/{e1}")
    o.ok("DELETE", f"/time/{e2}")
    o.ok("PATCH", f"/boards/{board}/members/{x.id}", {"role_id": f["role_viewer"]})
    o.ok("DELETE", f"/roles/{role}")
    return n[0], problems


def bin_flow(w: World, f: dict):
    """Bin columns (settings and who may set them up) and reading archived cards (archive.view)."""
    expect, problems, n = checker("bins and archive")
    o, v, x = w.people["owner"], w.people["viewer"], w.extra
    board = o.ok("POST", "/boards", {"name": "authz bins " + RUN, "description": "", "lists": ["Todo", "Bin"]})["id"]
    d = o.ok("GET", f"/boards/{board}")
    todo, binl = (l["id"] for l in d["lists"])
    roles = {r["name"]: r for r in d["roles"]}
    expect("every default role may see the archive", all("archive.view" in roles[r]["permissions"] for r in roles))
    expect("a new board's bins archive after 30 days", d["board"]["bin_action"] == "archive" and d["board"]["bin_days"] == 30)
    expect("columns aren't bins to begin with", not any(l["is_bin"] for l in d["lists"]))
    # settings
    expect("an unknown bin action is refused", o.call("PATCH", f"/boards/{board}", {"bin_action": "shred"})[0] == 400)
    expect("0 days is refused", o.call("PATCH", f"/boards/{board}", {"bin_days": 0})[0] == 400)
    expect("more than a year is refused", o.call("PATCH", f"/boards/{board}", {"bin_days": 366})[0] == 400)
    expect("the owner sets 7 days", o.ok("PATCH", f"/boards/{board}", {"bin_days": 7})["bin_days"] == 7)
    o.ok("POST", f"/boards/{board}/members", {"user_id": v.id, "role_id": roles["Viewer"]["id"]})
    expect("a viewer can't change the bin setting", v.call("PATCH", f"/boards/{board}", {"bin_days": 14})[0] == 403)
    expect("nor make a column a bin", v.call("PATCH", f"/lists/{binl}", {"is_bin": True})[0] == 403)
    # making a column a bin needs the right to archive (or delete) every card
    role = o.ok("POST", f"/boards/{board}/roles", {"name": "authz bin " + secrets.token_hex(2), "permissions": ["lists.edit"]})["id"]
    o.ok("POST", f"/boards/{board}/members", {"user_id": x.id, "role_id": role})
    expect("column editing alone can't make a bin", x.call("PATCH", f"/lists/{binl}", {"is_bin": True})[0] == 403)
    o.ok("PATCH", f"/roles/{role}", {"permissions": ["lists.edit", "cards.archive"], "own_cards_only": True})
    expect("nor archiving only your own cards", x.call("PATCH", f"/lists/{binl}", {"is_bin": True})[0] == 403)
    o.ok("PATCH", f"/roles/{role}", {"permissions": ["lists.edit", "cards.archive", "board.manage"], "own_cards_only": False})
    expect("archiving every card can", x.call("PATCH", f"/lists/{binl}", {"is_bin": True})[0] == 200)
    expect("the column says it's a bin", next(l for l in o.ok("GET", f"/boards/{board}")["lists"] if l["id"] == binl)["is_bin"])
    expect("switching bins to delete needs cards.delete", x.call("PATCH", f"/boards/{board}", {"bin_action": "delete"})[0] == 403)
    expect("saving the same setting again is fine", x.call("PATCH", f"/boards/{board}", {"bin_action": "archive", "bin_days": 7})[0] == 200)
    o.ok("PATCH", f"/boards/{board}", {"bin_action": "delete"})
    o.ok("PATCH", f"/lists/{binl}", {"is_bin": False})
    expect("with delete, making a bin needs cards.delete", x.call("PATCH", f"/lists/{binl}", {"is_bin": True})[0] == 403)
    expect("and so does changing the time", x.call("PATCH", f"/boards/{board}", {"bin_days": 14})[0] == 403)
    o.ok("PATCH", f"/boards/{board}", {"bin_action": "archive"})
    o.ok("PATCH", f"/lists/{binl}", {"is_bin": True})
    # the setting travels with templates and export → import
    bt = o.ok("POST", f"/boards/{board}/save-as-template", {"name": "authz bin tpl " + RUN})
    nb = o.ok("POST", "/boards", {"name": "authz bin from tpl " + RUN, "description": "", "lists": [], "template_id": bt["id"]})["id"]
    nd = o.ok("GET", f"/boards/{nb}")
    expect("a board made from a template keeps its bin", [l["name"] for l in nd["lists"] if l["is_bin"]] == ["Bin"] and nd["board"]["bin_days"] == 7)
    exported = o.ok("GET", f"/boards/{board}/export?format=json")
    expect("the export marks the bin", any(c.get("bin") for c in exported.get("columns", [])) and exported["board"].get("bin") == {"action": "archive", "days": 7})
    code, imported = o.upload("/import", "bin.json", json.dumps(exported).encode(), "application/json", {"name": "authz bin import " + RUN})
    ib = imported.get("board_id") if code == 200 else None
    idd = o.ok("GET", f"/boards/{ib}") if ib else {"lists": [], "board": {}}
    expect("an imported board keeps its bin", [l["name"] for l in idd["lists"] if l["is_bin"]] == ["Bin"] and idd["board"].get("bin_days") == 7)
    for extra in filter(None, (nb, ib)):
        o.ok("DELETE", f"/boards/{extra}")
        o.ok("DELETE", f"/boards/{extra}/permanent")
    o.ok("DELETE", f"/board-templates/{bt['id']}")
    # reading archived cards
    card = o.ok("POST", f"/lists/{todo}/cards", {"title": "authz archived read"})["id"]
    cm = o.ok("POST", f"/cards/{card}/comments", {"body": "still readable"})["id"]
    st, att = o.upload(f"/cards/{card}/attachments", "kept.txt", b"kept")
    att_id = att["id"] if st == 200 else None
    o.ok("DELETE", f"/cards/{card}")
    expect("a viewer lists the archive", any(c["id"] == card for c in v.ok("GET", f"/boards/{board}/archived-cards")))
    expect("and opens the archived card", v.ok("GET", f"/cards/{card}")["card"]["title"] == "authz archived read")
    expect("with its history", any(i.get("body") == "still readable" for i in v.ok("GET", f"/cards/{card}/timeline")))
    expect("its files", att_id is not None and v.call("GET", f"/files/{att_id}")[0] == 200)
    t = v.ok("GET", f"/cards/{card}/time")
    expect("and its timesheet, read-only", t["can_log"] is False and t["can_manage"] is False and t["can_estimate"] is False)
    expect("an archived card can't be changed", o.call("PATCH", f"/cards/{card}", {"title": "nope"})[0] == 404)
    expect("nor commented on", o.call("POST", f"/cards/{card}/comments", {"body": "nope"})[0] in (403, 404))
    expect("your own comment on it can't be edited", o.call("PATCH", f"/comments/{cm}", {"body": "nope"})[0] == 404)
    expect("nor deleted", o.call("DELETE", f"/comments/{cm}")[0] == 404)
    expect("nor your own file on it", att_id is not None and o.call("DELETE", f"/attachments/{att_id}")[0] == 404)
    o.ok("PATCH", f"/roles/{role}", {"permissions": ["cards.edit"]})
    expect("without archive.view the archive is hidden", x.call("GET", f"/boards/{board}/archived-cards")[0] == 403)
    expect("and archived columns too", x.call("GET", f"/boards/{board}/archived-lists")[0] == 403)
    expect("an archived card can't be opened", x.call("GET", f"/cards/{card}")[0] == 403)
    expect("nor its history", x.call("GET", f"/cards/{card}/timeline")[0] == 403)
    expect("nor its timesheet", x.call("GET", f"/cards/{card}/time")[0] == 403)
    expect("nor its files", att_id is not None and x.call("GET", f"/files/{att_id}")[0] == 403)
    live = o.ok("POST", f"/lists/{todo}/cards", {"title": "authz live"})["id"]
    expect("cards on the board still open", x.call("GET", f"/cards/{live}")[0] == 200)
    expect("a restored card opens again", o.call("POST", f"/cards/{card}/restore")[0] == 200 and x.call("GET", f"/cards/{card}")[0] == 200)
    o.ok("DELETE", f"/boards/{board}")
    o.ok("DELETE", f"/boards/{board}/permanent")
    return n[0], problems


def dept_page_flow(w: World, f: dict):
    """The Department page: department roles and their permissions, who may give which role, adding and removing
    people, and "Department boards" access."""
    expect, problems, n = checker("department page")
    a, o, e, v, x = w.admin, w.people["owner"], w.people["editor"], w.people["viewer"], w.extra
    D = a.ok("POST", "/admin/departments", {"name": "authz deptpage " + RUN})["id"]
    D2 = a.ok("POST", "/admin/departments", {"name": "authz deptpage two " + RUN})["id"]
    m = a.ok("GET", f"/departments/{D}/manage")
    admin_role = next((r for r in m["roles"] if r["is_admin"]), None)
    expect("a new department has a Department admin role with every permission",
           admin_role is not None and sorted(admin_role["permissions"]) == ["dept.boards", "dept.edit", "dept.members"])
    a.ok("PUT", f"/admin/departments/{D}/members", {"add": [e.id, v.id, x.id]})
    expect("a plain member can't open the page", e.call("GET", f"/departments/{D}/manage")[0] == 403)
    expect("and has no department permissions", e.ok("GET", "/me")["department_perms"] == [])
    expect("only admins make roles", e.call("POST", f"/departments/{D}/roles", {"name": "nope", "permissions": []})[0] == 403)
    expect("an unknown permission is refused", a.call("POST", f"/departments/{D}/roles", {"name": "bad", "permissions": ["dept.everything"]})[0] == 400)
    lead = a.ok("POST", f"/departments/{D}/roles", {"name": "Lead", "permissions": ["dept.members"]})["id"]
    boards_role = a.ok("POST", f"/departments/{D}/roles", {"name": "Boards", "permissions": ["dept.boards"]})["id"]
    expect("role names are unique in a department", a.call("POST", f"/departments/{D}/roles", {"name": "lead", "permissions": []})[0] == 409)
    other_role = a.ok("POST", f"/departments/{D2}/roles", {"name": "Elsewhere", "permissions": ["dept.edit"]})["id"]
    a.ok("PUT", f"/departments/{D}/members/{e.id}/role", {"role_id": lead})
    me = e.ok("GET", "/me")
    expect("a role's permissions show on /me", me["department_perms"] == ["dept.members"] and me["department_role_id"] == lead)
    em = e.ok("GET", f"/departments/{D}/manage")
    expect("a Lead opens the page", em["my"]["permissions"] == ["dept.members"] and not em["my"]["admin"] and not em["my"]["add_remove"])
    # giving roles
    expect("a Lead gives the Lead role", e.call("PUT", f"/departments/{D}/members/{v.id}/role", {"role_id": lead})[0] == 200)
    expect("not their own role", e.call("PUT", f"/departments/{D}/members/{e.id}/role", {"role_id": None})[0] == 403)
    expect("not the admin role", e.call("PUT", f"/departments/{D}/members/{x.id}/role", {"role_id": admin_role["id"]})[0] == 403)
    expect("not a role allowing more than theirs", e.call("PUT", f"/departments/{D}/members/{x.id}/role", {"role_id": boards_role})[0] == 403)
    expect("not another department's role", a.call("PUT", f"/departments/{D}/members/{x.id}/role", {"role_id": other_role})[0] == 400)
    expect("not someone outside the department", e.call("PUT", f"/departments/{D}/members/{o.id}/role", {"role_id": lead})[0] == 404)
    expect("a Lead can't edit the department", e.call("PATCH", f"/departments/{D}", {"name": "nope"})[0] == 403)
    expect("nor see its boards", e.call("GET", f"/departments/{D}/boards")[0] == 403)
    # adding and removing: super admins only, unless the department allows it
    expect("adding people is off by default", e.call("POST", f"/departments/{D}/members", {"user_ids": [o.id]})[0] == 403)
    expect("so is taking them out", e.call("DELETE", f"/departments/{D}/members/{v.id}")[0] == 403)
    a.ok("PATCH", f"/admin/departments/{D}", {"members_managed": True})
    expect("the page says when it's allowed", e.ok("GET", f"/departments/{D}/manage")["my"]["add_remove"] is True)
    expect("then a Lead takes someone out", e.call("DELETE", f"/departments/{D}/members/{v.id}")[0] == 200)
    expect("and they lose their role", v.ok("GET", "/me")["department_role_id"] is None)
    expect("people without a department are offered", any(c["id"] == v.id for c in e.ok("GET", f"/departments/{D}/candidates")))
    expect("and can be added", e.ok("POST", f"/departments/{D}/members", {"user_ids": [v.id]})["added"] == 1)
    a.ok("PUT", f"/admin/departments/{D2}/members", {"add": [o.id]})
    expect("people in another department can't be pulled in", e.ok("POST", f"/departments/{D}/members", {"user_ids": [o.id]})["added"] == 0)
    expect("nobody takes themselves out", e.call("DELETE", f"/departments/{D}/members/{e.id}")[0] == 403)
    # the admin role
    a.ok("PUT", f"/departments/{D}/members/{x.id}/role", {"role_id": admin_role["id"]})
    expect("a Lead can't change a Department admin's role", e.call("PUT", f"/departments/{D}/members/{x.id}/role", {"role_id": None})[0] == 403)
    expect("nor take them out", e.call("DELETE", f"/departments/{D}/members/{x.id}")[0] == 403)
    expect("a Department admin edits roles", x.call("PATCH", f"/department-roles/{lead}", {"permissions": ["dept.members", "dept.edit"]})[0] == 200)
    expect("a Lead can't", e.call("PATCH", f"/department-roles/{lead}", {"permissions": ["dept.members", "dept.boards"]})[0] == 403)
    expect("the admin role's permissions are fixed", x.call("PATCH", f"/department-roles/{admin_role['id']}", {"permissions": []})[0] == 400)
    expect("and it can't be deleted", x.call("DELETE", f"/department-roles/{admin_role['id']}")[0] == 400)
    expect("a Lead with dept.edit renames the department", e.call("PATCH", f"/departments/{D}", {"name": "authz deptpage renamed " + RUN})[0] == 200)
    # Department boards
    eb = e.ok("POST", "/boards", {"name": "authz dept board " + RUN, "description": "", "lists": ["A"]})["id"]
    ob = o.ok("POST", "/boards", {"name": "authz other dept board " + RUN, "description": "", "lists": ["A"]})["id"]
    listed = x.ok("GET", f"/departments/{D}/boards")
    expect("a Department admin sees the department's boards", any(b["id"] == eb for b in listed) and not any(b["id"] == ob for b in listed))
    expect("opens one without being a member", x.call("GET", f"/boards/{eb}")[0] == 200)
    expect("and manages it", x.call("PATCH", f"/boards/{eb}", {"name": "authz dept board renamed " + RUN})[0] == 200)
    items = a.ok("GET", f"/admin/audit?topic=boards&user={x.id}")["entries"]
    expect("which is in the admin audit log", any(i["kind"] == "board_updated" and i.get("target_id") == eb and i.get("actor_id") == x.id for i in items))
    expect("another department's board stays closed", x.call("GET", f"/boards/{ob}")[0] == 404)
    expect("a Lead without dept.boards can't open it", e.call("GET", f"/boards/{eb}")[0] == 200 and v.call("GET", f"/boards/{eb}")[0] == 404)
    a.ok("PUT", f"/departments/{D}/members/{v.id}/role", {"role_id": boards_role})
    expect("the Boards role opens it", v.call("GET", f"/boards/{eb}")[0] == 200)
    expect("a Lead can't demote someone whose role allows more", e.call("PUT", f"/departments/{D}/members/{v.id}/role", {"role_id": None})[0] == 403)
    expect("nor take them out", e.call("DELETE", f"/departments/{D}/members/{v.id}")[0] == 403 and v.ok("GET", "/me")["department_role_id"] == boards_role)
    e.ok("DELETE", f"/boards/{eb}")
    arch = next((b for b in v.ok("GET", f"/departments/{D}/boards") if b["id"] == eb), None)
    expect("an archived board stays on the department's list", arch is not None and arch["archived_at"] is not None)
    expect("and a Boards role holder restores it", v.call("POST", f"/boards/{eb}/restore")[0] == 200 and e.call("GET", f"/boards/{eb}")[0] == 200)
    # moving someone drops their role, and the access with it
    a.ok("PUT", f"/admin/departments/{D2}/members", {"add": [x.id]})
    xm = x.ok("GET", "/me")
    expect("moving to another department drops the role", xm["department_role_id"] is None and xm["department_perms"] == [])
    expect("and the old department's boards close", x.call("GET", f"/boards/{eb}")[0] == 404)
    expect("and the new department's page stays closed", x.call("GET", f"/departments/{D2}/manage")[0] == 403)
    # the board's creator leaving takes it out of the department
    a.ok("PUT", f"/admin/departments/{D2}/members", {"add": [e.id]})
    expect("a board leaves with its creator", v.call("GET", f"/boards/{eb}")[0] == 404 and not any(b["id"] == eb for b in a.ok("GET", f"/departments/{D}/boards")))
    expect("deleting a role makes its people plain members", a.call("DELETE", f"/department-roles/{boards_role}")[0] == 200 and v.ok("GET", "/me")["department_role_id"] is None)
    for b in (eb, ob):
        a.ok("DELETE", f"/boards/{b}")
        a.ok("DELETE", f"/boards/{b}/permanent")
    a.ok("DELETE", f"/admin/departments/{D}")
    a.ok("DELETE", f"/admin/departments/{D2}")
    return n[0], problems


def person_card_flow(w: World, f: dict):
    """The profile card shown when hovering someone: only boards you share, and board roles only where you can look."""
    expect, problems, n = checker("person card")
    o, e, a = w.people["owner"], w.people["editor"], w.admin
    out = w.people["outsider"]
    board = f["board"]
    c = o.ok("GET", f"/users/{o.id}/card?board={board}")
    expect("your own card says it's you", c["you"] is True and c["username"] == o.ok("GET", "/me")["username"])
    c = e.ok("GET", f"/users/{o.id}/card?board={board}")
    expect("a fellow member sees the role on the board", c["board_role"] is not None and not c["you"])
    expect("and the board you share", any(b["id"] == board for b in c["shared_boards"]) and c["shared_count"] >= 1)
    secret = o.ok("POST", "/boards", {"name": "authz private " + RUN, "description": "", "lists": ["A"]})["id"]
    c = e.ok("GET", f"/users/{o.id}/card")
    expect("boards you're not on stay hidden", not any(b["id"] == secret for b in c["shared_boards"]))
    c = out.ok("GET", f"/users/{o.id}/card?board={board}")
    expect("an outsider gets no board role", c["board_role"] is None)
    expect("and no shared boards", c["shared_count"] == 0 and c["shared_boards"] == [])
    o.ok("PUT", f"/cards/{f['card2']}/assignees", {"ids": [e.id]})
    expect("open cards count on shared boards", o.ok("GET", f"/users/{e.id}/card")["open_cards"] >= 1)
    expect("but not for someone who can't see them", out.ok("GET", f"/users/{e.id}/card")["open_cards"] == 0)
    o.ok("PUT", f"/cards/{f['card2']}/assignees", {"ids": []})
    expect("an unknown person is 404", e.call("GET", "/users/00000000-0000-0000-0000-000000000000/card")[0] == 404)
    expect("signing in is needed", Client("anon").call("GET", f"/users/{o.id}/card")[0] == 401)
    o.ok("DELETE", f"/boards/{secret}")
    o.ok("DELETE", f"/boards/{secret}/permanent")
    # contact info
    sec_before = a.ok("GET", "/admin/security")
    o.ok("PATCH", "/me", {"email": f"authz.{RUN}.owner@example.com"})
    me = o.ok("GET", "/me")
    expect("the email is hidden by default", me["show_email"] is False and out.ok("GET", f"/users/{o.id}/card")["email"] is None)
    expect("you see your own", o.ok("GET", f"/users/{o.id}/card")["email"] == me["email"])
    r = o.ok("PATCH", "/me", {"phone": " +66 81 234 5678 ", "contact_links": [{"label": " LINE ", "value": "@ann"}, {"label": "", "value": ""}], "show_email": True})
    expect("contact info is saved trimmed, empty rows dropped", r["phone"] == "+66 81 234 5678" and r["contact_links"] == [{"label": "LINE", "value": "@ann"}])
    c = out.ok("GET", f"/users/{o.id}/card")
    expect("anyone signed in sees it on the card", c["phone"] == "+66 81 234 5678" and c["contact_links"][0]["value"] == "@ann" and c["email"] == me["email"])
    expect("a phone number must be one", o.call("PATCH", "/me", {"phone": "call me maybe"})[0] == 400)
    r = o.ok("PATCH", "/me", {"phone_code": "66"})
    expect("a country code is saved with its +", r["phone_code"] == "+66" and out.ok("GET", f"/users/{o.id}/card")["phone_code"] == "+66")
    expect("and must be one", o.call("PATCH", "/me", {"phone_code": "+66a"})[0] == 400 and o.call("PATCH", "/me", {"phone_code": "+12345"})[0] == 400)
    expect("at most 3 other ways", o.call("PATCH", "/me", {"contact_links": [{"label": str(i), "value": "x"} for i in range(4)]})[0] == 400)
    expect("each needs both parts", o.call("PATCH", "/me", {"contact_links": [{"label": "LINE", "value": ""}]})[0] == 400)
    r = o.ok("PATCH", "/me", {"phone": "", "phone_code": "", "contact_links": [], "show_email": False})
    # a super admin can show everyone's email, whatever they chose
    expect("the owner's email is hidden by their choice", out.ok("GET", f"/users/{o.id}/card")["email"] is None)
    expect("only super admins show everyone's email", o.call("PUT", "/admin/security", {"show_emails": True})[0] == 403)
    a.ok("PUT", "/admin/security", {"show_emails": True})
    expect("then every card shows the email", out.ok("GET", f"/users/{o.id}/card")["email"] == me["email"])
    expect("and the person is told", o.ok("GET", "/me")["emails_forced"] is True)
    expect("the other security settings are kept", a.ok("GET", "/admin/security")["public_links"] == sec_before["public_links"])
    a.ok("PUT", "/admin/security", {"show_emails": False})
    expect("off again: back to their own choice", out.ok("GET", f"/users/{o.id}/card")["email"] is None and o.ok("GET", "/me")["emails_forced"] is False)
    expect("it can all be cleared", r["phone"] is None and r["phone_code"] is None and r["contact_links"] == [] and out.ok("GET", f"/users/{o.id}/card")["email"] is None)
    o.ok("PATCH", "/me", {"email": ""})
    return n[0], problems


def agenda_flow(w: World, f: dict):
    """My day: my own open cards due soon, and only on boards I'm still a member of."""
    import datetime as dt
    expect, problems, n = checker("my day")
    o, e, v, x = w.people["owner"], w.people["editor"], w.people["viewer"], w.extra
    when = lambda days: (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=days)).isoformat()
    mk = lambda title, days: o.ok("POST", f"/lists/{f['list']}/cards", {"title": title, "due_at": when(days)})["id"]
    soon, late, past, theirs = mk("authz agenda soon", 2), mk("authz agenda late", 30), mk("authz agenda past", -40), mk("authz agenda x", 1)
    for c in (soon, late, past):
        o.ok("PUT", f"/cards/{c}/assignees", {"ids": [e.id]})
    ids = lambda who: {k["id"] for k in who.ok("GET", "/me/agenda")}
    mine = e.ok("GET", "/me/agenda")
    got = {k["id"] for k in mine}
    expect("a card due in two days is on my list", soon in got)
    expect("so is one overdue for weeks", past in got)
    expect("one due in a month isn't", late not in got)
    expect("someone else's list doesn't have my cards", not ({soon, past} & ids(v)))
    row = next((k for k in mine if k["id"] == soon), {})
    expect("it can be ticked off (a done status, and I may change the status)", bool(row.get("done_status_id")) and row.get("can_status") is True)
    done = row.get("done_status_id")
    if done:
        e.ok("PATCH", f"/cards/{soon}", {"status_id": done})
        expect("a finished card drops off", soon not in ids(e))
    # a viewer can't change the status, and leaving the board takes its cards off the list
    if o.call("POST", f"/boards/{f['board']}/members", {"user_id": x.id, "role_id": f["role_viewer"]})[0] == 409:
        o.ok("PATCH", f"/boards/{f['board']}/members/{x.id}", {"role_id": f["role_viewer"]})
    o.ok("PUT", f"/cards/{theirs}/assignees", {"ids": [x.id]})
    xr = next((k for k in x.ok("GET", "/me/agenda") if k["id"] == theirs), None)
    expect("a viewer's card is listed without the tick box", xr is not None and xr["can_status"] is False)
    o.ok("DELETE", f"/boards/{f['board']}/members/{x.id}")
    expect("after leaving the board its cards are gone from my list", theirs not in ids(x))
    o.ok("POST", f"/boards/{f['board']}/members", {"user_id": x.id, "role_id": f["role_viewer"]})
    # choices (Profile → My day): odd values are refused; watched cards only when asked for; a shorter look-ahead
    expect("an unknown look-ahead is refused", e.call("PATCH", "/me", {"my_day": {"days": 99}})[0] == 400)
    expect("unknown choices are refused", e.call("PATCH", "/me", {"my_day": {"nope": True}})[0] in (400, 422))
    watched = mk("authz agenda watched", 1)
    e.ok("PUT", f"/cards/{watched}/watch", {"watching": True})
    expect("a watched card isn't listed by default", watched not in ids(e))
    e.ok("PATCH", "/me", {"my_day": {"watching": True, "days": 30}})
    got = {k["id"]: k for k in e.ok("GET", "/me/agenda")}
    expect("it is once I ask for watched cards", got.get(watched, {}).get("reason") == "watching")
    expect("a 30-day look-ahead takes in the card due in a month", late in got)
    e.ok("PATCH", "/me", {"my_day": {}})
    expect("back to the defaults", e.ok("GET", "/me")["my_day"] == {"show": True, "days": 7, "watching": False, "created": False, "overdue": True, "started": True, "per_group": 5})
    for c in (soon, late, past, theirs, watched):
        o.call("DELETE", f"/cards/{c}")
    return n[0], problems


def column_status_flow(w: World, f: dict):
    """Columns linked to statuses: moving sets the status, setting the status moves the card; archived and deleted
    columns and deleted statuses drop out of the link."""
    expect, problems, n = checker("column status")
    o, v = w.people["owner"], w.people["viewer"]
    board = o.ok("POST", "/boards", {"name": "authz colstatus " + RUN, "description": "", "lists": ["A", "B", "C", "D"]})["id"]
    d = o.ok("GET", f"/boards/{board}")
    A, B, C, D = (l["id"] for l in d["lists"])
    st = o.ok("POST", f"/boards/{board}/statuses", {"name": "authz Shipped", "color": "#22c55e"})["id"]
    st2 = o.ok("POST", f"/boards/{board}/statuses", {"name": "authz Review", "color": "#0ea5e9"})["id"]
    o.ok("PATCH", f"/statuses/{st}", {"is_done": True})
    o.ok("POST", f"/boards/{board}/members", {"user_id": v.id, "role_id": next(r["id"] for r in d["roles"] if r["name"] == "Viewer")})
    other_status = o.ok("GET", f"/boards/{f['board']}")["statuses"][0]["id"]
    expect("a viewer can't link a column", v.call("PATCH", f"/lists/{B}", {"status_id": st})[0] == 403)
    expect("another board's status is refused", o.call("PATCH", f"/lists/{B}", {"status_id": other_status})[0] == 400)
    expect("linking saves (0.5.1's single status_id still works)", o.ok("PATCH", f"/lists/{B}", {"status_id": st})["status_ids"] == [st])
    card = lambda cid: next(c for c in o.ok("GET", f"/boards/{board}")["cards"] if c["id"] == cid)
    mk = lambda lst, title: o.ok("POST", f"/lists/{lst}/cards", {"title": title})["id"]
    c1 = mk(A, "authz cs 1")
    first_status = card(c1)["status_id"]
    o.ok("POST", f"/cards/{c1}/move", {"list_id": B, "index": 0})
    expect("moving into a linked column sets its status", card(c1)["status_id"] == st)
    expect("a done status marks it finished", o.ok("GET", f"/cards/{c1}")["card"]["done_at"] is not None)
    o.ok("POST", f"/cards/{c1}/move", {"list_id": A, "index": 0})
    expect("moving out keeps the status", card(c1)["status_id"] == st)
    o.ok("PATCH", f"/cards/{c1}", {"status_id": first_status})
    expect("an unlinked status doesn't move it", card(c1)["list_id"] == A)
    o.ok("PATCH", f"/cards/{c1}", {"status_id": st})
    expect("setting the linked status moves it to the column", card(c1)["list_id"] == B)
    expect("a new card made in a linked column starts with its status", card(mk(B, "authz cs new"))["status_id"] == st)
    # the link travels with "save as board template" and with an export → import (by status name)
    st_name = lambda dd, sid: next((x["name"] for x in dd["statuses"] if x["id"] == sid), None)
    linked_B = lambda dd: [st_name(dd, x) for x in next(l for l in dd["lists"] if l["name"] == "B")["status_ids"]] == ["authz Shipped"] and "authz Shipped"
    bt = o.ok("POST", f"/boards/{board}/save-as-template", {"name": "authz cs tpl " + RUN})
    nb = o.ok("POST", "/boards", {"name": "authz cs from tpl " + RUN, "description": "", "lists": [], "template_id": bt["id"]})["id"]
    expect("a board made from a template keeps the link", linked_B(o.ok("GET", f"/boards/{nb}")) == "authz Shipped")
    exported = o.ok("GET", f"/boards/{board}/export?format=json")
    expect("the export names the linked statuses", any(c.get("statuses") == ["authz Shipped"] for c in exported.get("columns", [])))
    code, imported = o.upload("/import", "cs.json", json.dumps(exported).encode(), "application/json", {"name": "authz cs import " + RUN})
    ib = imported.get("board_id") if code == 200 else None
    expect("an imported board keeps the link", bool(ib) and linked_B(o.ok("GET", f"/boards/{ib}")) == "authz Shipped")
    for extra in filter(None, (nb, ib)):
        o.ok("DELETE", f"/boards/{extra}")
        o.ok("DELETE", f"/boards/{extra}/permanent")
    o.ok("DELETE", f"/board-templates/{bt['id']}")
    # several columns on one status: the first, unless already in one
    o.ok("PATCH", f"/lists/{A}", {"status_id": st2})
    o.ok("PATCH", f"/lists/{C}", {"status_id": st2})
    c2 = mk(C, "authz cs 2")
    o.ok("PATCH", f"/cards/{c2}", {"status_id": st})
    o.ok("PATCH", f"/cards/{c2}", {"status_id": st2})
    expect("given a status of several columns, it goes to the first", card(c2)["list_id"] == A)
    c3 = mk(C, "authz cs 3")
    expect("one already in a linked column stays", card(c3)["status_id"] == st2 and card(c3)["list_id"] == C)
    # bulk move follows the link too
    c4 = mk(D, "authz cs 4")
    o.ok("POST", f"/boards/{board}/cards/bulk", {"card_ids": [c4], "action": "move", "list_id": B})
    expect("a bulk move sets the status", card(c4)["status_id"] == st)
    # archived column: skipped; deleted column: the link goes with it
    o.ok("POST", f"/lists/{A}/archive")
    o.ok("PATCH", f"/cards/{c4}", {"status_id": st2})
    expect("an archived column is skipped (next linked column)", card(c4)["list_id"] == C)
    o.ok("DELETE", f"/lists/{C}")
    c5 = mk(D, "authz cs 5")
    o.ok("PATCH", f"/cards/{c5}", {"status_id": st2})
    expect("with the column deleted, the status no longer moves cards", card(c5)["list_id"] == D and card(c5)["status_id"] == st2)
    # deleted status: the column is unlinked
    o.ok("DELETE", f"/statuses/{st}")
    lists = {l["id"]: l for l in o.ok("GET", f"/boards/{board}")["lists"]}
    expect("deleting the status unlinks the column", lists[B]["status_ids"] == [])
    o.ok("POST", f"/cards/{c5}/move", {"list_id": B, "index": 0})
    expect("an unlinked column leaves the status alone", card(c5)["status_id"] == st2)
    # several statuses on one column: the first unless the card already has one, or the one asked for
    st3 = o.ok("POST", f"/boards/{board}/statuses", {"name": "authz Blocked", "color": "#ef4444"})["id"]
    expect("a column takes several statuses", sorted(o.ok("PATCH", f"/lists/{B}", {"status_ids": [st2, st3]})["status_ids"]) == sorted([st2, st3]))
    expect("a status of another board is refused", o.call("PATCH", f"/lists/{B}", {"status_ids": [st2, other_status]})[0] == 400)
    m1 = mk(D, "authz cs m1")
    o.ok("PATCH", f"/cards/{m1}", {"status_id": first_status})
    o.ok("POST", f"/cards/{m1}/move", {"list_id": B, "index": 0})
    expect("moving in without a choice takes the column's first status", card(m1)["status_id"] == st2)
    o.ok("POST", f"/cards/{m1}/move", {"list_id": D, "index": 0})
    o.ok("PATCH", f"/cards/{m1}", {"status_id": first_status})
    o.ok("POST", f"/cards/{m1}/move", {"list_id": B, "index": 0, "status_id": st3})
    expect("…or the one picked", card(m1)["status_id"] == st3)
    o.ok("POST", f"/cards/{m1}/move", {"list_id": D, "index": 0})
    expect("a status the column doesn't have is refused", o.call("POST", f"/cards/{m1}/move", {"list_id": B, "index": 0, "status_id": first_status})[0] == 400 and card(m1)["list_id"] == D)
    o.ok("POST", f"/cards/{m1}/move", {"list_id": B, "index": 0})
    expect("a card that already has one of them keeps it", card(m1)["status_id"] == st3)
    # one status on several columns: the first, or the one picked
    E = o.ok("POST", f"/boards/{board}/lists", {"name": "E"})["id"]
    o.ok("PATCH", f"/lists/{E}", {"status_ids": [st3]})
    m2 = mk(D, "authz cs m2")
    o.ok("PATCH", f"/cards/{m2}", {"status_id": st3, "list_id": E})
    expect("given a status of several columns, it goes to the one picked", card(m2)["list_id"] == E)
    m3 = mk(D, "authz cs m3")
    expect("a column without that status is refused", o.call("PATCH", f"/cards/{m3}", {"status_id": st3, "list_id": D})[0] == 400 and card(m3)["status_id"] != st3)
    o.ok("PATCH", f"/cards/{m3}", {"status_id": st3})
    expect("…without a pick, the first of them", card(m3)["list_id"] == B)
    m4, m5 = mk(D, "authz cs m4"), mk(D, "authz cs m5")
    o.ok("POST", f"/boards/{board}/cards/bulk", {"card_ids": [m4, m5], "action": "move", "list_id": B, "status_id": st3})
    expect("a bulk move takes the picked status", card(m4)["status_id"] == st3 and card(m5)["status_id"] == st3 and card(m4)["list_id"] == B)
    o.ok("POST", f"/boards/{board}/cards/bulk", {"card_ids": [m4], "action": "update", "changes": {"status_id": st2}})
    o.ok("POST", f"/boards/{board}/cards/bulk", {"card_ids": [m4, m5], "action": "update", "changes": {"status_id": st3, "list_id": E}})
    expect("a bulk status change moves only cards not already in one of its columns", card(m4)["list_id"] == B and card(m5)["list_id"] == B)
    x = mk(D, "authz cs x")
    o.ok("POST", f"/boards/{board}/cards/bulk", {"card_ids": [x], "action": "update", "changes": {"status_id": st3, "list_id": E}})
    expect("…to the picked column", card(x)["list_id"] == E)
    exported = o.ok("GET", f"/boards/{board}/export?format=json")
    code, imported = o.upload("/import", "cs2.json", json.dumps(exported).encode(), "application/json", {"name": "authz cs import2 " + RUN})
    ib = imported.get("board_id") if code == 200 else None
    got = o.ok("GET", f"/boards/{ib}") if ib else {"lists": [], "statuses": []}
    names = lambda dd, ln: sorted(st_name(dd, i) for i in next((l["status_ids"] for l in dd["lists"] if l["name"] == ln), []))
    expect("an import keeps several statuses per column", names(got, "B") == ["authz Blocked", "authz Review"] and names(got, "E") == ["authz Blocked"])
    if ib:
        o.ok("DELETE", f"/boards/{ib}")
        o.ok("DELETE", f"/boards/{ib}/permanent")
    o.ok("DELETE", f"/boards/{board}")
    o.ok("DELETE", f"/boards/{board}/permanent")
    return n[0], problems


def owner_flow(w: World, f: dict):
    """Card owner: starts as the creator, can be handed to a member; "own cards only" roles follow the owner."""
    expect, problems, n = checker("card owner")
    o, e, c, v, x = w.people["owner"], w.people["editor"], w.people["commenter"], w.people["viewer"], w.people["outsider"]
    board = o.ok("POST", "/boards", {"name": "authz owner " + RUN, "description": "", "lists": ["A", "B"]})["id"]
    d = o.ok("GET", f"/boards/{board}")
    A, B = (l["id"] for l in d["lists"])
    editor = next(r for r in d["roles"] if r["name"] == "Editor")
    limited = o.ok("POST", f"/boards/{board}/roles", {"name": "authz limited", "permissions": editor["permissions"], "own_cards_only": True})["id"]
    viewer_role = next(r["id"] for r in d["roles"] if r["name"] == "Viewer")
    for who, role in ((e, limited), (c, limited), (v, viewer_role)):
        o.ok("POST", f"/boards/{board}/members", {"user_id": who.id, "role_id": role})
    card = lambda cid: next(k for k in o.ok("GET", f"/boards/{board}")["cards"] if k["id"] == cid)
    k = e.ok("POST", f"/lists/{A}/cards", {"title": "authz owned"})["id"]
    expect("a new card is owned by its creator", card(k)["owner_id"] == e.id)
    expect("the card detail has the owner", o.ok("GET", f"/cards/{k}")["card"]["owner_id"] == e.id)
    expect("a limited member can't edit someone else's card", c.call("PATCH", f"/cards/{k}", {"priority": 2})[0] == 403)
    expect("…nor take it over", c.call("PATCH", f"/cards/{k}", {"owner_id": c.id})[0] == 403)
    expect("a viewer can't change the owner", v.call("PATCH", f"/cards/{k}", {"owner_id": v.id})[0] == 403)
    st, err = e.call("PATCH", f"/cards/{k}", {"owner_id": x.id})
    expect("an outsider can't be the owner", st == 400 and (err or {}).get("error") == "invalid_owner")
    expect("null leaves the owner as is", e.call("PATCH", f"/cards/{k}", {"owner_id": None})[0] == 200 and card(k)["owner_id"] == e.id)
    expect("the owner hands the card over", e.call("PATCH", f"/cards/{k}", {"owner_id": c.id})[0] == 200 and card(k)["owner_id"] == c.id)
    tl = o.ok("GET", f"/cards/{k}/timeline")
    ev = [i for i in (tl if isinstance(tl, list) else tl.get("items", [])) if i.get("kind") == "owner"]
    expect("the handover is in the card's history", len(ev) == 1)
    expect("the previous owner loses the rights", e.call("PATCH", f"/cards/{k}", {"priority": 1})[0] == 403
           and e.call("POST", f"/cards/{k}/move", {"list_id": B, "index": 0})[0] == 403)
    expect("the new owner gets them", c.call("PATCH", f"/cards/{k}", {"priority": 3})[0] == 200
           and c.call("POST", f"/cards/{k}/move", {"list_id": B, "index": 0})[0] == 200)
    bulk = f"/boards/{board}/cards/bulk"
    r1 = e.ok("POST", bulk, {"card_ids": [k], "action": "update", "changes": {"priority": 0}})
    r2 = c.ok("POST", bulk, {"card_ids": [k], "action": "update", "changes": {"priority": 1}})
    expect("bulk changes follow the owner", r1["done"] == 0 and r2["done"] == 1)
    up = c.upload(f"/cards/{k}/attachments", "o.txt", b"owner file")
    fid = (up[1] or {}).get("id") if up[0] == 200 else None
    expect("the new owner can attach and delete files", bool(fid) and c.call("DELETE", f"/attachments/{fid}")[0] in (200, 204))
    o.ok("PATCH", f"/cards/{k}", {"owner_id": o.id})
    expect("the board owner can hand any card around", card(k)["owner_id"] == o.id)
    # My day "cards I own"
    import datetime as dt
    soon = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=1)).isoformat()
    o.ok("PATCH", f"/cards/{k}", {"owner_id": c.id, "due_at": soon})
    c.ok("PATCH", "/me", {"my_day": {"created": True}})
    got = {i["id"]: i for i in c.ok("GET", "/me/agenda")}
    expect("My day lists a card I was handed", got.get(k, {}).get("reason") == "created")
    c.ok("PATCH", "/me", {"my_day": {}})
    # the public link doesn't give out who owns what
    share = o.ok("PUT", f"/boards/{board}/share", {"enabled": True, "comments": False, "files": False})
    pub = Client("anon").call("GET", "/public/" + share["url"].rsplit("/p/", 1)[1])[1]
    expect("the public link has no owners", all(i.get("owner_id") is None for i in pub["cards"]))
    o.ok("PUT", f"/boards/{board}/share", {"enabled": False})
    # copies made by import and board templates are owned by whoever made them
    code, imp = e.upload("/import", "own.json", json.dumps(o.ok("GET", f"/boards/{board}/export?format=json")).encode(), "application/json", {"name": "authz owner import " + RUN})
    ib = imp.get("board_id") if code == 200 else None
    expect("imported cards are owned by the importer", bool(ib) and all(i["owner_id"] == e.id for i in e.ok("GET", f"/boards/{ib}")["cards"]))
    bt = o.ok("POST", f"/boards/{board}/save-as-template", {"name": "authz owner tpl " + RUN, "include_cards": True})
    nb = o.ok("POST", "/boards", {"name": "authz owner from tpl " + RUN, "description": "", "lists": [], "template_id": bt["id"]})["id"]
    cards = o.ok("GET", f"/boards/{nb}")["cards"]
    expect("cards from a board template are owned by its user", bool(cards) and all(i["owner_id"] == o.id for i in cards))
    o.ok("DELETE", f"/board-templates/{bt['id']}")
    if ib:
        e.ok("DELETE", f"/boards/{ib}")
        e.ok("DELETE", f"/boards/{ib}/permanent")
    for b_ in (nb, board):
        o.ok("DELETE", f"/boards/{b_}")
        o.ok("DELETE", f"/boards/{b_}/permanent")
    return n[0], problems


def auto_assign_flow(w: World, f: dict):
    """Board auto-assign and card template assignees: only board members, template assignees take its place."""
    expect, problems, n = checker("auto-assign")
    o, e, v, a = w.people["owner"], w.people["editor"], w.people["viewer"], w.admin
    board, lst = f["board"], f["list"]
    outsider = w.people["outsider"]
    expect("an editor can't change it", e.call("PATCH", f"/boards/{board}", {"auto_assign": {"enabled": True, "creator": True}})[0] == 403)
    expect("unknown fields are refused", o.call("PATCH", f"/boards/{board}", {"auto_assign": {"enabled": True, "nope": 1}})[0] in (400, 422))
    saved = o.ok("PATCH", f"/boards/{board}", {"auto_assign": {"enabled": True, "creator": True, "user_ids": [v.id, outsider.id, v.id]}})["auto_assign"]
    expect("only board members are kept", saved.get("user_ids") == [v.id])
    c = e.ok("POST", f"/lists/{lst}/cards", {"title": "authz auto 1"})
    expect("a new card goes to its creator and the chosen people", set(c["assignee_ids"]) == {e.id, v.id})
    note = [x for x in v.ok("GET", "/notifications").get("items", []) if x.get("card_id") == c["id"] and x.get("kind") == "assigned"]
    expect("the chosen people are told", len(note) == 1)
    tpl = o.ok("POST", f"/boards/{board}/templates", {"name": "authz auto tpl", "title": "authz from tpl", "assignee_ids": [o.id, outsider.id]})
    expect("a template keeps only board members", tpl["assignee_ids"] == [o.id])
    c = e.ok("POST", f"/lists/{lst}/cards", {"title": "", "template_id": tpl["id"]})
    expect("a template's assignees take the place of auto-assign", c["assignee_ids"] == [o.id])
    o.ok("PATCH", f"/templates/{tpl['id']}", {"assignee_ids": []})
    c = e.ok("POST", f"/lists/{lst}/cards", {"title": "", "template_id": tpl["id"]})
    expect("a template without assignees uses auto-assign", set(c["assignee_ids"]) == {e.id, v.id})
    o.ok("PATCH", f"/boards/{board}", {"auto_assign": {"enabled": False, "creator": True, "user_ids": [v.id]}})
    c = e.ok("POST", f"/lists/{lst}/cards", {"title": "authz auto off"})
    expect("switched off: no one", c["assignee_ids"] == [])
    expect("switched off keeps the choices", o.ok("GET", f"/boards/{board}")["board"]["auto_assign"].get("user_ids") == [v.id])
    o.ok("DELETE", f"/templates/{tpl['id']}")
    o.ok("PATCH", f"/boards/{board}", {"auto_assign": {}})
    return n[0], problems


def admin_boards_flow(w: World, f: dict):
    """Admin → Boards: a super admin manages someone else's board through the board endpoints, without joining it,
    and each change is in the audit log. The board's own owner changing it leaves no audit entry."""
    expect, problems, n = checker("admin boards")
    a, o, x = w.admin, w.people["owner"], w.extra
    b = o.ok("POST", "/boards", {"name": "authz admin manage " + RUN, "description": "", "lists": ["Todo"]})["id"]
    audit = lambda: [e for e in a.ok("GET", "/admin/audit?topic=boards")["entries"] if e.get("target_id") == b]
    kinds = lambda: [e["kind"] for e in audit()]
    d = a.ok("GET", f"/boards/{b}")
    expect("an admin can open a board they aren't on", d["board"]["id"] == b and a.id not in {m["user_id"] for m in d["members"]})
    editor = next(r["id"] for r in d["roles"] if not r["is_owner"])
    owner_role = next(r["id"] for r in d["roles"] if r["is_owner"])
    a.ok("PATCH", f"/boards/{b}", {"name": "authz admin renamed " + RUN})
    e = next((e for e in audit() if e["kind"] == "board_updated"), {})
    expect("renaming it is logged, with the old name", e.get("data", {}).get("from") == "authz admin manage " + RUN)
    a.ok("POST", f"/boards/{b}/members", {"user_id": x.id, "role_id": editor})
    a.ok("PATCH", f"/boards/{b}/members/{x.id}", {"user_id": x.id, "role_id": owner_role})
    expect("adding a member and changing their role are logged", {"board_member_added", "board_member_changed"} <= set(kinds()))
    a.ok("PATCH", f"/boards/{b}/members/{x.id}", {"user_id": x.id, "role_id": editor})
    expect("the last owner can't be demoted, even by an admin", a.call("PATCH", f"/boards/{b}/members/{o.id}", {"user_id": o.id, "role_id": editor})[0] == 409)
    expect("nor removed", a.call("DELETE", f"/boards/{b}/members/{o.id}")[0] == 409)
    a.ok("DELETE", f"/boards/{b}/members/{x.id}")
    expect("removing a member is logged", "board_member_removed" in kinds())
    before = len(audit())
    o.ok("PATCH", f"/boards/{b}", {"description": "the owner's own change"})
    o.ok("POST", f"/boards/{b}/members", {"user_id": x.id, "role_id": editor})
    o.ok("DELETE", f"/boards/{b}/members/{x.id}")
    expect("the owner's own changes aren't in the audit log", len(audit()) == before)
    a.ok("DELETE", f"/boards/{b}")
    expect("archiving it is logged", "board_archived" in kinds())
    expect("an archived board can't be opened for settings", a.call("GET", f"/boards/{b}")[0] == 404)
    a.ok("POST", f"/boards/{b}/restore")
    expect("restoring it is logged", "board_restored" in kinds())
    expect("the admin still isn't a member", a.id not in {m["user_id"] for m in a.ok("GET", f"/boards/{b}")["members"]})
    a.ok("DELETE", f"/boards/{b}/permanent")
    expect("deleting it is logged", "board_deleted" in kinds())
    return n[0], problems


def recent_flow(w: World, f: dict):
    """Recent cards: recorded when a card is opened, newest first, only what you can still see."""
    expect, problems, n = checker("recent cards")
    o, e, x = w.people["owner"], w.people["editor"], w.people["outsider"]
    A = o.ok("POST", "/boards", {"name": "authz recent A " + RUN, "description": "", "lists": ["L"]})
    B = o.ok("POST", "/boards", {"name": "authz recent B " + RUN, "description": "", "lists": ["L"]})
    DA, DB = o.ok("GET", f"/boards/{A['id']}"), o.ok("GET", f"/boards/{B['id']}")
    la, lb = DA["lists"][0]["id"], DB["lists"][0]["id"]
    role = next(r["id"] for r in DA["roles"] if r["name"] == "Editor")
    o.ok("POST", f"/boards/{A['id']}/members", {"user_id": e.id, "role_id": role})
    ca = [o.ok("POST", f"/lists/{la}/cards", {"title": f"authz a{i}"})["id"] for i in range(7)]
    cb = o.ok("POST", f"/lists/{lb}/cards", {"title": "authz b0"})["id"]
    recent = lambda who, q="": who.ok("GET", "/recent" + q)
    # the permission matrix above already opened a few cards as these people, so look at this flow's boards only
    expect("nothing opened yet on this board: empty", recent(e, f"?board_id={A['id']}") == [])
    for cid in ca:
        e.ok("POST", f"/cards/{cid}/view")
    r = recent(e, f"?board_id={A['id']}")
    expect("5 by default, newest first", [c["id"] for c in r] == ca[::-1][:5])
    expect("the all-boards list starts with the same cards", [c["id"] for c in recent(e)] == ca[::-1][:5])
    expect("each says its board and column", r[0]["board_id"] == A["id"] and r[0]["list_name"] == "L" and r[0]["number"] >= 1 and "board_color" in r[0])
    expect("limit is respected and capped at 10", len(recent(e, "?limit=2")) == 2 and len(recent(e, f"?board_id={A['id']}&limit=99")) == 7 and len(recent(e, "?limit=99")) <= 10)
    e.ok("POST", f"/cards/{ca[0]}/view")
    rr = recent(e, f"?board_id={A['id']}&limit=10")
    expect("opening a card again moves it to the top, once", [c["id"] for c in rr][:2] == [ca[0], ca[6]] and len({c["id"] for c in rr}) == 7)
    expect("other people's lists are separate", recent(o, f"?board_id={A['id']}") == [] and recent(x, f"?board_id={A['id']}") == [])
    expect("an outsider can't record a card they can't read", x.call("POST", f"/cards/{ca[0]}/view")[0] in (403, 404) and recent(x, f"?board_id={A['id']}") == [])
    expect("an unknown card is 404", e.call("POST", "/cards/00000000-0000-0000-0000-000000000000/view")[0] == 404)
    expect("signing in is needed", Client("anon").call("GET", "/recent")[0] == 401 and Client("anon").call("POST", f"/cards/{ca[0]}/view")[0] == 401)
    # per board
    o.ok("POST", f"/cards/{cb}/view")
    o.ok("POST", f"/cards/{ca[1]}/view")
    expect("a board's list holds only its own cards", [c["id"] for c in recent(o, f"?board_id={B['id']}")] == [cb] and [c["id"] for c in recent(o, f"?board_id={A['id']}")] == [ca[1]])
    expect("all boards together, newest first", [c["id"] for c in recent(o)][:2] == [ca[1], cb])
    expect("asking for a board you can't see gives nothing", recent(x, f"?board_id={A['id']}") == [] and recent(e, f"?board_id={B['id']}") == [])
    # what disappears
    o.ok("POST", f"/cards/{ca[2]}/view")
    o.ok("DELETE", f"/cards/{ca[2]}")  # archive
    expect("an archived card drops out", ca[2] not in [c["id"] for c in recent(o, "?limit=10")])
    e.ok("POST", f"/cards/{ca[3]}/view")
    o.ok("DELETE", f"/boards/{A['id']}/members/{e.id}")
    expect("leaving the board hides its cards", not any(c["board_id"] == A["id"] for c in recent(e, "?limit=10")) and recent(e, f"?board_id={A['id']}") == [])
    o.ok("POST", f"/boards/{A['id']}/members", {"user_id": e.id, "role_id": role})
    expect("and back again they return", ca[3] in [c["id"] for c in recent(e, f"?board_id={A['id']}&limit=10")])
    # only the latest 50 are kept
    big = o.ok("POST", "/boards", {"name": "authz recent C " + RUN, "description": "", "lists": ["L"]})
    lc = o.ok("GET", f"/boards/{big['id']}")["lists"][0]["id"]
    many = [o.ok("POST", f"/lists/{lc}/cards", {"title": f"authz c{i}"})["id"] for i in range(55)]
    for cid in many:
        o.ok("POST", f"/cards/{cid}/view")
    expect("only the latest 50 are kept", len(recent(o, f"?board_id={big['id']}&limit=10")) == 10 and many[0] not in [c["id"] for c in recent(o, f"?board_id={big['id']}&limit=10")])
    for bid in (A["id"], B["id"], big["id"]):
        o.ok("DELETE", f"/boards/{bid}")
        o.ok("DELETE", f"/boards/{bid}/permanent")
    return n[0], problems


def tokens_flow(w: World, f: dict):
    expect, problems, n = checker("API tokens")
    e, v = w.people["editor"], w.people["viewer"]
    r = e.ok("POST", "/me/tokens", {"name": "authz read", "scope": "read", "expires_days": 30})
    PASSWORDS.append(r["token"])
    expect("tokens look like kanb_…", r["token"].startswith("kanb_") and r["info"]["prefix"] in r["token"])
    expect("the token itself is never listed", r["token"] not in json.dumps(e.ok("GET", "/me/tokens")))
    read = Client("read token")
    read.bearer = r["token"]
    expect("a read token reads", read.call("GET", f"/boards/{f['board']}")[0] == 200 and read.ok("GET", "/me")["id"] == e.id)
    st, x = read.call("PATCH", f"/cards/{f['card']}", {"priority": 1})
    expect(f"a read token can't write ({st} {x})", st == 403 and (x or {}).get("error") == "token_read_only")
    wr = e.ok("POST", "/me/tokens", {"name": "authz write", "scope": "write"})
    PASSWORDS.append(wr["token"])
    write = Client("write token")
    write.bearer = wr["token"]
    expect("a write token writes", write.call("POST", f"/cards/{f['card']}/comments", {"body": "from a script"})[0] == 200)
    expect("with its owner's permissions only", write.call("DELETE", f"/boards/{f['board']}/permanent")[0] == 403)
    for method, path, body in [("GET", "/me/tokens", None), ("POST", "/me/tokens", {"name": "x", "scope": "write"}), ("POST", "/me/password", {"current_password": "x", "new_password": "Hijack-12345678"}),
                               ("POST", "/me/2fa/setup", {}), ("GET", "/me/sessions", None), ("DELETE", "/me/sessions", None), ("GET", "/me/sso", None),
                               ("GET", "/me/passkeys", None), ("POST", "/me/passkeys/options", {}),
                               ("PATCH", "/me", {"email": "attacker@example.com"})]:
        st, x = write.call(method, path, body)
        expect(f"a token can't {method} {path} ({st} {x})", st == 403 and (x or {}).get("error") == "token_not_allowed")
    expect("but may change harmless settings", write.call("PATCH", "/me", {"theme": "dark"})[0] == 200)
    # a reverse proxy's Basic auth in front of Kanb sends its own Authorization header: the session still counts
    req = urllib.request.Request(BASE + "/api/me", headers={"Origin": BASE, "Authorization": "Basic dXNlcjpwYXNz"})
    try:
        with v.opener.open(req, timeout=30) as resp:
            st = resp.status
    except urllib.error.HTTPError as err:
        st = err.code
    expect(f"a session with a proxy's Basic auth header still works ({st})", st == 200)
    write.call("POST", "/auth/logout", {})
    expect("signing out (a session thing) doesn't touch a token", write.call("GET", "/me")[0] == 200)
    expect("no live updates with a token", write.websocket(f"/boards/{f['board']}/ws") != 101)
    st, _ = Client("query").call("GET", "/me?access_token=" + wr["token"])
    expect("a token in the address is ignored", st == 401)
    bad = Client("bad")
    bad.bearer = "kanb_" + "0" * 64
    expect("an unknown token is refused", bad.call("GET", "/me")[0] == 401)
    junk = Client("junk")
    junk.bearer = "not-a-token"
    expect("a malformed one too", junk.call("GET", "/me")[0] == 401)
    rid = r["info"]["id"]
    expect("nobody else can revoke it", v.call("DELETE", f"/me/tokens/{rid}")[0] == 404)
    e.ok("DELETE", f"/me/tokens/{rid}")
    expect("a revoked token stops working", read.call("GET", "/me")[0] == 401)
    expect("a bad expiry is refused", e.call("POST", "/me/tokens", {"name": "x", "scope": "read", "expires_days": 0})[0] == 400)
    expect("a bad scope is refused", e.call("POST", "/me/tokens", {"name": "x", "scope": "admin"})[0] == 400)
    # the account's own state applies
    w.admin.ok("PATCH", f"/admin/users/{e.id}", {"is_active": False})
    expect("a deactivated account's token is refused", write.call("GET", "/me")[0] == 401)
    w.admin.ok("PATCH", f"/admin/users/{e.id}", {"is_active": True})
    expect("and works again when reactivated", write.call("GET", "/me")[0] == 200)
    # (deactivating also signed the editor out: nothing after this uses their session)
    w.admin.ok("DELETE", f"/admin/users/{e.id}/sessions")
    expect("signing someone out everywhere revokes their tokens", write.call("GET", "/me")[0] == 401)
    log = w.admin.ok("GET", f"/admin/audit?user={e.id}")
    expect("creating and revoking are in the activity log", {"token_created", "token_revoked"} <= {x["kind"] for x in log["entries"]})
    expect("the token never is", r["token"] not in json.dumps(log) and wr["token"] not in json.dumps(log))
    return n[0], problems


def bulk_flow(w: World, f: dict):
    o, v, e, x = w.people["owner"], w.people["viewer"], w.people["editor"], w.people["outsider"]
    problems, checked = [], 0

    def expect(label: str, ok: bool):
        nonlocal checked
        checked += 1
        if not ok:
            problems.append("bulk: " + label)

    url = f"/boards/{f['board']}/cards/bulk"
    a = o.ok("POST", f"/lists/{f['list']}/cards", {"title": "bulk a", "description": ""})["id"]
    c = o.ok("POST", f"/lists/{f['list']}/cards", {"title": "bulk b", "description": ""})["id"]
    cards = lambda: {k["id"]: k for k in o.ok("GET", f"/boards/{f['board']}")["cards"]}

    r = e.ok("POST", url, {"card_ids": [a, c], "action": "move", "list_id": f["list2"]})
    now = cards()
    expect(f"an editor moves both ({r})", r["done"] == 2 and now[a]["list_id"] == f["list2"] and now[c]["list_id"] == f["list2"])
    order = [k["id"] for k in sorted(now.values(), key=lambda k: k["position"]) if k["list_id"] == f["list2"]]
    expect("they keep their order", order.index(a) < order.index(c))
    r = e.ok("POST", url, {"card_ids": [a, c], "action": "update", "changes": {"priority": 2, "title": "renamed by bulk"}})
    now = cards()
    expect("an update changes them all", r["done"] == 2 and now[a]["priority"] == 2 and now[c]["priority"] == 2)
    expect("but never renames", now[a]["title"] == "bulk a")
    r = o.ok("POST", url, {"card_ids": [a, c], "action": "labels", "add": [f["label"]]})
    expect("labels are added", r["done"] == 2 and f["label"] in cards()[c]["label_ids"])
    o.ok("POST", url, {"card_ids": [a], "action": "labels", "remove": [f["label"]]})
    now = cards()
    expect("and removed, from those cards only", f["label"] not in now[a]["label_ids"] and f["label"] in now[c]["label_ids"])
    r = o.ok("POST", url, {"card_ids": [a], "action": "assignees", "add": [x.id]})
    expect(f"only board members can be assigned ({r})", x.id not in cards()[a]["assignee_ids"])

    r = v.ok("POST", url, {"card_ids": [a, c], "action": "update", "changes": {"priority": 0}})
    expect(f"a viewer changes nothing ({r})", r["done"] == 0 and len(r["failed"]) == 2 and cards()[a]["priority"] == 2)
    r = o.ok("POST", url, {"card_ids": [a, f["x_card"]], "action": "update", "changes": {"priority": 1}})
    expect(f"another board's card is refused ({r})", r["done"] == 1 and r["failed"] == [{"id": f["x_card"], "error": "not_found"}])
    xb = x.ok("GET", f"/boards/{f['x_board']}")
    expect("and left alone", next(k for k in xb["cards"] if k["id"] == f["x_card"])["priority"] == 0)
    st, _ = x.call("POST", url, {"card_ids": [a], "action": "watch"})
    expect("an outsider can't use it", st in (403, 404))
    expect("an unknown action is refused", o.call("POST", url, {"card_ids": [a], "action": "explode"})[0] == 400)
    expect("too many cards are refused", o.call("POST", url, {"card_ids": [f"00000000-0000-0000-0000-{i:012d}" for i in range(501)], "action": "watch"})[0] == 400)
    r = v.ok("POST", url, {"card_ids": [a, c], "action": "watch", "watching": True})
    expect("a viewer may watch them", r["done"] == 2 and {a, c} <= set(v.ok("GET", f"/boards/{f['board']}")["watching"]))
    v.ok("POST", url, {"card_ids": [a, c], "action": "watch", "watching": False})
    r = e.ok("POST", url, {"card_ids": [a, c], "action": "archive"})
    expect("archive takes them off the board", r["done"] == 2 and a not in cards() and c not in cards())
    return checked, problems


# ---------------------------------------------------------------- single sign-on

class FakeIdp:
    """A tiny OpenID Connect provider on 127.0.0.1: discovery, authorize (no login form: it signs in whoever
    `next` says), token (checks the client secret, the redirect URI and PKCE) and userinfo. `tamper` changes the
    next ID token, to check that the server refuses it. `multi=True` behaves like Microsoft's "common" endpoint:
    its issuer is `{url}/{tenantid}/v2.0`, and each token's iss is filled in from its `tid`."""

    TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad"

    def __init__(self, client_id: str, secret: str, multi: bool = False):
        self.client_id, self.secret, self.multi = client_id, secret, multi
        self.next: dict = {}
        self.tamper: dict = {}
        self.codes: dict = {}
        self.userinfo: dict = {}
        idp = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def send(self, status: int, body: Any = None, location: Optional[str] = None):
                self.send_response(status)
                if location:
                    self.send_header("Location", location)
                data = json.dumps(body).encode() if body is not None else b""
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                u = urllib.parse.urlparse(self.path)
                q = dict(urllib.parse.parse_qsl(u.query))
                if u.path.endswith("/.well-known/openid-configuration"):
                    issuer = idp.url + "/{tenantid}/v2.0" if idp.multi else idp.url
                    return self.send(200, {"issuer": issuer, "authorization_endpoint": idp.url + "/authorize", "token_endpoint": idp.url + "/token",
                                           "userinfo_endpoint": idp.url + "/userinfo", "token_endpoint_auth_methods_supported": ["client_secret_basic"]})
                if u.path == "/authorize":
                    if q.get("client_id") != idp.client_id or q.get("response_type") != "code" or q.get("code_challenge_method") != "S256":
                        return self.send(400, {"error": "invalid_request"})
                    code = secrets.token_hex(16)
                    idp.codes[code] = (dict(idp.next), q["nonce"], q["code_challenge"], q["redirect_uri"])
                    sep = "&" if "?" in q["redirect_uri"] else "?"
                    return self.send(302, location=f"{q['redirect_uri']}{sep}code={code}&state={urllib.parse.quote(q['state'])}")
                if u.path == "/userinfo":
                    token = self.headers.get("Authorization", "").removeprefix("Bearer ")
                    return self.send(200, idp.userinfo.get(token, {})) if token in idp.userinfo else self.send(401, {})
                self.send(404, {})

            def do_POST(self):
                if self.path != "/token":
                    return self.send(404, {})
                form = dict(urllib.parse.parse_qsl(self.rfile.read(int(self.headers.get("Content-Length", 0))).decode()))
                basic = base64.b64encode(f"{idp.client_id}:{idp.secret}".encode()).decode()
                if self.headers.get("Authorization") != "Basic " + basic:
                    return self.send(401, {"error": "invalid_client"})
                got = idp.codes.pop(form.get("code", ""), None)
                if got is None:
                    return self.send(400, {"error": "invalid_grant"})
                claims, nonce, challenge, redirect = got
                verifier_hash = base64.urlsafe_b64encode(hashlib.sha256(form.get("code_verifier", "").encode()).digest()).decode().rstrip("=")
                if verifier_hash != challenge or form.get("redirect_uri") != redirect:
                    return self.send(400, {"error": "invalid_grant"})
                now = int(time.time())
                base = {"iss": idp.url, "aud": idp.client_id, "exp": now + 300, "iat": now, "nonce": nonce}
                if idp.multi:
                    tid = claims.get("tid", FakeIdp.TENANT)
                    base.update(iss=f"{idp.url}/{tid}/v2.0", tid=tid)
                token = dict(base, **claims)
                token.update(idp.tamper)
                token = {k: v for k, v in token.items() if v is not None}
                b64 = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip("=")
                access = "at-" + secrets.token_hex(8)
                idp.userinfo[access] = {k: v for k, v in claims.items() if v is not None}
                id_token = b64({"alg": "RS256", "kid": "test"}) + "." + b64(token) + ".c2lnbmF0dXJl"
                self.send(200, {"access_token": access, "token_type": "Bearer", "expires_in": 300, "id_token": id_token})

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()


def sso_signin(c: Client, idp: FakeIdp, claims: dict, tamper: Optional[dict] = None, pid: Optional[str] = None, link: bool = False, mangle=None):
    """The browser's trip: Kanb → provider → Kanb's callback. Returns (status, Location) of the callback.
    `pid`: which provider (the only one when left out); `link`: connecting from Profile instead of signing in."""
    idp.next, idp.tamper = claims, tamper or {}
    if link:
        st, r = c.call("POST", "/me/sso/link", {"provider": pid} if pid else {})
        if st != 200:
            return st, None
        to_idp = r["url"]
    else:
        st, to_idp = c.hop("/auth/sso/start" + (f"?provider={pid}" if pid else ""))
        if st not in (302, 303, 307) or not to_idp or not to_idp.startswith(idp.url):
            return st, to_idp
    st, back = Client("browser at the provider").hop(to_idp)
    if st != 302 or not back:
        return st, back
    # the redirect URI is on PUBLIC_ORIGIN's first address (maybe the dev frontend): call the same path here
    u = urllib.parse.urlparse(back)
    path = u.path.removeprefix("/api") + "?" + (mangle(u.query) if mangle else u.query)
    return c.hop(path)


def sso_flow(w: World):
    problems, checked = [], 0

    def expect(label: str, ok: bool):
        nonlocal checked
        checked += 1
        if not ok:
            problems.append("single sign-on: " + label)

    secret = "idp-secret-" + RUN
    PASSWORDS.append(secret)
    idp = FakeIdp("kanb-" + RUN, secret)
    idp_b = FakeIdp("kanb-b-" + RUN, secret + "-b")
    PASSWORDS.append(secret + "-b")
    idp_ms = FakeIdp("kanb-ms-" + RUN, secret + "-ms", multi=True)
    PASSWORDS.append(secret + "-ms")
    a = w.admin
    prev_signup = a.ok("GET", "/admin/signups")
    signup_on = bool(a.ok("GET", "/admin/sso").get("signup"))
    conf = {"enabled": True, "issuer": idp.url, "client_id": idp.client_id, "client_secret": secret, "label": "authz TestIdP",
            "allowed_domains": ["allowed.example"], "trust_email": False}
    created: list = []

    def add(body: dict) -> str:
        before = {p["id"] for p in a.ok("GET", "/admin/sso")["providers"]}
        v = a.ok("POST", "/admin/sso/providers", body)
        pid = next(p["id"] for p in v["providers"] if p["id"] not in before)
        created.append(pid)
        return pid

    try:
        st, e = a.call("POST", "/admin/sso/providers", dict(conf, issuer="http://idp.example.com"))
        expect(f"a plain-http provider (not this machine) is refused ({st} {e})", st == 400 and (e or {}).get("error") == "sso_issuer_https")
        st, e = a.call("POST", "/admin/sso/providers", dict(conf, client_secret=None, client_id=""))
        expect("can't be switched on half filled in", st == 400)
        pid = add(conf)
        view = a.ok("GET", "/admin/sso")
        mine_view = next(p for p in view["providers"] if p["id"] == pid)
        expect("saved", mine_view["enabled"] is True and mine_view["has_secret"] is True)
        expect("the secret is never sent back", secret not in json.dumps(view))
        expect("the check finds the provider", a.ok("POST", "/admin/sso/test", conf).get("ok") is True)
        opts = Client("anon").ok("GET", "/auth/options").get("sso") or {}
        expect("the sign-in page shows its button", any(p["id"] == pid and p["label"] == "authz TestIdP" for p in opts.get("providers", [])))
        st, e = w.people["owner"].call("PUT", f"/admin/sso/providers/{pid}", dict(conf, enabled=False))
        expect("only a super admin can change it", st == 403)
        only_one = len(opts.get("providers", [])) == 1

        # an existing account, matched by its verified email address
        uname = f"authz_{RUN}_sso1"
        email = f"{uname}@example.com"
        a.ok("POST", "/admin/users", {"username": uname, "display_name": "authz sso1", "email": email, "password": "Sso1-" + RUN + "-pw",
                                      "is_super_admin": False, "can_create_boards": True, "locale": "en", "send_invite": False})
        PASSWORDS.append("Sso1-" + RUN + "-pw")
        sub1 = "sub-" + secrets.token_hex(4)
        c = Client("sso1")
        st, loc = sso_signin(c, idp, {"sub": sub1, "email": email, "email_verified": True, "name": "Somchai"}, pid=pid)
        expect(f"signs in an existing account by verified email ({st} {loc})", st == 303 and loc == "/")
        me = c.call("GET", "/me")[1] or {}
        expect("as the right person", me.get("username") == uname)
        expect("an admin-set password doesn't block an SSO session", c.call("GET", "/boards")[0] == 200)
        if only_one:
            st, loc = sso_signin(Client("x"), idp, {"sub": sub1, "email": email, "email_verified": True})
            expect(f"with one provider, a start link without ?provider still works ({loc})", loc == "/")
        c2 = Client("sso1 again")
        st, loc = sso_signin(c2, idp, {"sub": sub1, "email": "changed-" + email, "email_verified": True}, pid=pid)
        expect("the provider account stays connected when its email changes", st == 303 and (c2.call("GET", "/me")[1] or {}).get("username") == uname)
        st, loc = sso_signin(Client("x"), idp, {"sub": "sub-" + secrets.token_hex(4), "email": email, "email_verified": False}, pid=pid)
        expect(f"an unverified email never signs in as that account ({loc})", loc == f"/login?sso_error={'email_unverified' if signup_on else 'no_account'}&provider={pid}")
        sign_ins = a.ok("GET", "/admin/audit?topic=signin")
        expect("the sign-in is in the activity log as SSO", any(x.get("kind") == "sign_in" and (x.get("data") or {}).get("method") == "sso" for x in (sign_ins or {}).get("entries", [])))

        # forged or broken answers
        for label, tamper, code in [("another app's token", {"aud": "someone-else"}, "wrong_audience"),
                                    ("a token from another provider", {"iss": "https://evil.example.com"}, "wrong_issuer"),
                                    ("an expired token", {"exp": int(time.time()) - 3600}, "expired_token"),
                                    ("a token for another sign-in", {"nonce": "replayed"}, "bad_nonce")]:
            st, loc = sso_signin(Client("x"), idp, {"sub": sub1, "email": email, "email_verified": True}, tamper, pid=pid)
            expect(f"refuses {label} ({loc})", st == 303 and loc == f"/login?sso_error={code}&provider={pid}")
        st, loc = sso_signin(Client("x"), idp, {"sub": sub1}, pid=pid, mangle=lambda q: re.sub(r"state=[^&]+", "state=forged", q))
        expect(f"refuses a forged state ({loc})", loc == f"/login?sso_error=invalid_state&provider={pid}")
        # the callback only works once, and only in the browser that started it
        c3 = Client("x")
        idp.next, idp.tamper = {"sub": sub1, "email": email, "email_verified": True}, {}
        _, to_idp = c3.hop(f"/auth/sso/start?provider={pid}")
        _, back = Client("p").hop(to_idp)
        cb = urllib.parse.urlparse(back)
        cb_path = cb.path.removeprefix("/api") + "?" + cb.query
        st, loc = Client("another browser").hop(cb_path)
        expect(f"another browser can't use the callback ({loc})", loc == "/login?sso_error=expired")
        st, loc = c3.hop(cb_path)
        expect(f"the starting browser can ({loc})", loc == "/")
        st, loc = c3.hop(cb_path)
        expect(f"but only once ({loc})", loc == "/login?sso_error=expired")
        # a wrong client secret: the provider refuses the code
        a.ok("PUT", f"/admin/sso/providers/{pid}", dict(conf, client_secret="wrong-" + RUN))
        st, loc = sso_signin(Client("x"), idp, {"sub": sub1, "email": email, "email_verified": True}, pid=pid)
        expect(f"a wrong client secret fails cleanly ({loc})", loc == f"/login?sso_error=token_failed&provider={pid}")
        a.ok("PUT", f"/admin/sso/providers/{pid}", conf)

        # a deactivated account
        uid1 = me.get("id")
        a.ok("PATCH", f"/admin/users/{uid1}", {"is_active": False})
        st, loc = sso_signin(Client("x"), idp, {"sub": sub1, "email": email, "email_verified": True}, pid=pid)
        expect(f"a deactivated account can't sign in ({loc})", loc == f"/login?sso_error=account_disabled&provider={pid}")
        a.ok("PATCH", f"/admin/users/{uid1}", {"is_active": True})
        c = Client("sso1 after reactivation")  # deactivating signed it out everywhere
        sso_signin(c, idp, {"sub": sub1, "email": email, "email_verified": True}, pid=pid)

        # a second provider, side by side
        pid_b = add({"enabled": True, "issuer": idp_b.url, "client_id": idp_b.client_id, "client_secret": secret + "-b", "label": "authz Second", "trust_email": False})
        labels = {p["id"]: p["label"] for p in (Client("anon").ok("GET", "/auth/options").get("sso") or {}).get("providers", [])}
        expect("both buttons are on the sign-in page", labels.get(pid) == "authz TestIdP" and labels.get(pid_b) == "authz Second")
        st, loc = sso_signin(Client("x"), idp_b, {"sub": sub1, "email": email, "email_verified": True})
        expect(f"with several providers, a start link must say which ({loc})", loc == "/login?sso_error=sso_off")
        cb2 = Client("sso1 via B")
        st, loc = sso_signin(cb2, idp_b, {"sub": "b-" + sub1, "email": email, "email_verified": True}, pid=pid_b)
        expect(f"the second provider signs in the same person by verified email ({loc})", loc == "/" and (cb2.call("GET", "/me")[1] or {}).get("id") == uid1)
        conns = c.ok("GET", "/me/sso")
        expect("Profile lists both connections by name", sorted(i["label"] for i in conns["identities"]) == ["authz Second", "authz TestIdP"])
        expect("…and nothing left to connect", all(p["connected"] for p in conns["providers"] if p["id"] in (pid, pid_b)))
        # a sign-in started with A can't be finished with a code from B
        cx = Client("mix")
        idp.next, idp.tamper = {"sub": sub1, "email": email, "email_verified": True}, {}
        _, to_a = cx.hop(f"/auth/sso/start?provider={pid}")
        state_a = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(to_a).query))["state"]
        idp_b.next, idp_b.tamper = {"sub": "b-" + sub1, "email": email, "email_verified": True}, {}
        _, to_b = Client("other").hop(f"/auth/sso/start?provider={pid_b}")
        _, back_b = Client("p").hop(to_b)
        code_b = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(back_b).query))["code"]
        st, loc = cx.hop(f"/auth/sso/callback?code={code_b}&state={urllib.parse.quote(state_a)}")
        expect(f"a code from another provider is refused ({loc})", loc == f"/login?sso_error=token_failed&provider={pid}")

        # Microsoft-style "any organisation" provider: issuer …/{tenantid}/v2.0
        ms_issuer = idp_ms.url + "/common/v2.0"
        ms_body = {"enabled": True, "issuer": ms_issuer, "client_id": idp_ms.client_id, "client_secret": secret + "-ms", "label": "authz Microsoft", "trust_email": True}
        st, e = a.call("POST", "/admin/sso/providers", ms_body)
        expect(f"trusting email addresses is refused for a multi-tenant provider ({st} {e})", st == 400 and (e or {}).get("error") == "sso_trust_multitenant")
        expect("the check says it's multi-tenant", a.ok("POST", "/admin/sso/test", ms_body).get("multi_tenant") is True)
        pid_ms = add(dict(ms_body, trust_email=False))
        st, loc = sso_signin(Client("x"), idp_ms, {"sub": "ms-" + sub1, "email": email}, pid=pid_ms)
        expect(f"no email_verified (like Microsoft): no match by email ({loc})", loc == f"/login?sso_error={'email_unverified' if signup_on else 'no_account'}&provider={pid_ms}")
        st, loc = sso_signin(c, idp_ms, {"sub": "ms-" + sub1, "email": email}, pid=pid_ms, link=True)
        expect(f"…but people can connect it themselves in Profile ({loc})", loc == f"/profile?tab=security&sso=linked&provider={pid_ms}")
        cm = Client("ms")
        st, loc = sso_signin(cm, idp_ms, {"sub": "ms-" + sub1, "email": email}, pid=pid_ms)
        expect(f"and then it signs them in ({loc})", loc == "/" and (cm.call("GET", "/me")[1] or {}).get("id") == uid1)
        st, loc = sso_signin(Client("x"), idp_ms, {"sub": "ms-" + sub1, "tid": "72f988bf-86f1-41af-91ab-2d7cd011db47"},
                             {"iss": f"{idp_ms.url}/{FakeIdp.TENANT}/v2.0"}, pid=pid_ms)
        expect(f"a token whose tenant doesn't match its issuer is refused ({loc})", loc == f"/login?sso_error=wrong_issuer&provider={pid_ms}")
        st, loc = sso_signin(Client("x"), idp_ms, {"sub": "ms-" + sub1, "tid": "../evil"}, pid=pid_ms)
        expect(f"so is a tenant id that isn't one ({loc})", loc == f"/login?sso_error=wrong_issuer&provider={pid_ms}")

        # removing a provider: its button goes, the links stay (and work again if it comes back)
        a.ok("DELETE", f"/admin/sso/providers/{pid_b}")
        created.remove(pid_b)
        ids = [p["id"] for p in (Client("anon").ok("GET", "/auth/options").get("sso") or {}).get("providers", [])]
        expect("a removed provider's button is gone", pid_b not in ids and pid in ids)
        expect("its connection is still listed (by host)", len(c.ok("GET", "/me/sso")["identities"]) == 3)
        st, loc = Client("x").hop(f"/auth/sso/start?provider={pid_b}")
        expect(f"and it can't be used ({loc})", loc == "/login?sso_error=sso_off")

        # connecting from Profile
        p = w.people["commenter"]
        sub2 = "sub-" + secrets.token_hex(4)
        st, loc = sso_signin(p, idp, {"sub": sub1}, pid=pid, link=True)
        expect(f"can't take over a provider account connected to someone else ({loc})", loc == f"/profile?tab=security&sso_error=linked_elsewhere&provider={pid}")
        st, loc = sso_signin(p, idp, {"sub": sub2, "email": "commenter@elsewhere.example"}, pid=pid, link=True)
        expect(f"connects ({loc})", loc == f"/profile?tab=security&sso=linked&provider={pid}")
        mine = p.ok("GET", "/me/sso")
        expect("Profile lists the connection", len(mine.get("identities", [])) == 1)
        other = Client("sso2")
        st, loc = sso_signin(other, idp, {"sub": sub2}, pid=pid)
        expect("now signs in as that person", loc == "/" and (other.call("GET", "/me")[1] or {}).get("id") == p.id)
        if mine.get("identities"):
            ident = mine["identities"][0]["id"]
            expect("nobody else can disconnect it", w.people["viewer"].call("DELETE", f"/me/sso/{ident}")[0] == 404)
            expect("its owner can", p.call("DELETE", f"/me/sso/{ident}")[0] == 200)

        # new people
        if signup_on:
            a.ok("PUT", "/admin/signups", {"approval": "review", "can_create_boards": True})
            st, loc = sso_signin(Client("x"), idp, {"sub": "sub-" + secrets.token_hex(4), "email": f"authz_{RUN}_far@other.example", "email_verified": True}, pid=pid)
            expect(f"new accounts only from allowed domains ({loc})", loc == f"/login?sso_error=domain_not_allowed&provider={pid}")
            new_email = f"authz_{RUN}_new@allowed.example"
            sub3 = "sub-" + secrets.token_hex(4)
            st, loc = sso_signin(Client("x"), idp, {"sub": sub3, "email": new_email, "email_verified": True, "preferred_username": f"authz_{RUN}_new"}, pid=pid)
            expect(f"a new account waits for approval ({loc})", loc == f"/login?sso_error=pending_approval&provider={pid}")
            waiting = {x["username"]: x["id"] for x in a.ok("GET", "/admin/signups")["waiting"]}
            nid = waiting.get(f"authz_{RUN}_new")
            expect("the admin sees it waiting", nid is not None)
            if nid:
                a.ok("POST", "/admin/signups/approve", {"ids": [nid]})
                n = Client("new")
                st, loc = sso_signin(n, idp, {"sub": sub3, "email": new_email, "email_verified": True}, pid=pid)
                expect(f"after approval it signs in ({loc})", loc == "/")
                expect("it has no password", (n.call("GET", "/me")[1] or {}).get("has_password") is False)
                st, _ = n.call("POST", "/me/password", {"new_password": "First-" + RUN + "-pw"})
                PASSWORDS.append("First-" + RUN + "-pw")
                expect("and may set a first one without a current password", st == 200)
                expect("which then works", Client("new pw").call("POST", "/auth/login", {"username": f"authz_{RUN}_new", "password": "First-" + RUN + "-pw"})[0] == 200)
                st, _ = n.call("POST", "/me/password", {"new_password": "Second-" + RUN + "-pw"})
                expect("but changing it needs the current one", st == 400)
        else:
            st, loc = sso_signin(Client("x"), idp, {"sub": "sub-" + secrets.token_hex(4), "email": f"authz_{RUN}_nobody@allowed.example", "email_verified": True}, pid=pid)
            expect(f"without ALLOW_SIGNUP, unknown people are refused ({loc})", loc == f"/login?sso_error=no_account&provider={pid}")

        # requiring single sign-on: passkeys are another way past it, so they follow the same rule as passwords
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        from softkey import Device
        pk_normal, pk_boss = make_user(a, "pksso"), make_user(a, "pksso_boss")
        a.ok("PATCH", f"/admin/users/{pk_boss.id}", {"is_super_admin": True})
        d_normal, d_boss = Device(), Device()
        expect("passkeys can be added before it is required", pk_add(pk_normal, d_normal) == 200 and pk_add(pk_boss, d_boss) == 200)
        viewer = w.people["viewer"]
        a.ok("PUT", "/admin/sso", {"require_sso": True})
        _, st, x = pk_login(d_normal)
        expect(f"with single sign-on required, a normal account's passkey is refused like its password ({st})", st == 403 and (x or {}).get("error") == "sso_required")
        _, st, x = pk_login(d_boss)
        expect(f"a super admin's passkey still works, like their password ({st})", st == 200)
        expect("password sessions of normal accounts end", viewer.call("GET", "/me")[0] == 401)
        st, e = Client("x").call("POST", "/auth/login", {"username": uname, "password": "Sso1-" + RUN + "-pw"})
        expect(f"password sign-in is refused for normal accounts ({st} {e})", st == 403 and (e or {}).get("error") == "sso_required")
        expect("super admins keep their password", Client("admin").call("POST", "/auth/login", {"username": ADMIN_USER, "password": ADMIN_PASSWORD})[0] == 200)
        expect("the admin's own session survives", a.call("GET", "/admin/sso")[0] == 200)
        expect("SSO sessions survive", c.call("GET", "/boards")[0] == 200)
        expect("can't change a password", c.call("POST", "/me/password", {"current_password": "x", "new_password": "Nope-12345678"})[0] == 403)
        if signup_on:
            st, e = Client("x").call("POST", "/auth/register", {"username": f"authz_{RUN}_form", "display_name": "", "email": f"authz_{RUN}_form@allowed.example", "password": "Form-12345678", "locale": "en"})
            expect(f"the sign-up form is closed ({st})", st == 403 and (e or {}).get("error") == "sso_required")
        expect("the sign-in page says so", (Client("anon").ok("GET", "/auth/options")["sso"] or {}).get("required") is True)
        # removing every provider can't leave "require" on (nobody but super admins could sign in)
        others = [x["id"] for x in a.ok("GET", "/admin/sso")["providers"] if x["id"] not in created and x["enabled"]]
        if not others:
            for x in list(created):
                a.ok("DELETE", f"/admin/sso/providers/{x}")
                created.remove(x)
            expect("with no provider left, require switches off", a.ok("GET", "/admin/sso")["require_sso"] is False)
            expect("…and password sign-in works again", Client("x").call("POST", "/auth/login", {"username": uname, "password": "Sso1-" + RUN + "-pw"})[0] == 200)
            expect("require can't be turned on without a provider", a.call("PUT", "/admin/sso", {"require_sso": True})[0] == 400)
    finally:
        a.call("PUT", "/admin/sso", {"require_sso": False})
        for x in created:
            a.call("DELETE", f"/admin/sso/providers/{x}")
        a.call("PUT", "/admin/signups", {"approval": prev_signup.get("approval", "review"), "can_create_boards": prev_signup.get("can_create_boards", True)})
        for i in (idp, idp_b, idp_ms):
            i.close()
    return checked, problems


def cleanup(w: World, prefix: str = ""):
    """Deleting a user also deletes the boards only they own, with their files."""
    prefix = prefix or f"authz_{RUN}"
    for c in list(w.people.values()) + [w.extra]:
        if c.id:
            w.admin.call("DELETE", f"/admin/users/{c.id}")
    _, users = w.admin.call("GET", "/admin/users")
    for u in users if isinstance(users, list) else []:
        if isinstance(u, dict) and str(u.get("username", "")).startswith(prefix) and not u.get("deleted_at"):
            w.admin.call("DELETE", f"/admin/users/{u['id']}")
    _, su = w.admin.call("GET", "/admin/signups")
    waiting = [x["id"] for x in (su or {}).get("waiting", []) if str(x.get("username", "")).startswith(prefix)] if isinstance(su, dict) else []
    if waiting:
        w.admin.call("POST", "/admin/signups/reject", {"ids": waiting})
    _, ssov = w.admin.call("GET", "/admin/sso")
    for p in (ssov or {}).get("providers", []) if isinstance(ssov, dict) else []:
        if str(p.get("label", "")).startswith("authz"):
            w.admin.call("DELETE", f"/admin/sso/providers/{p['id']}")
    _, deps = w.admin.call("GET", "/departments")
    for d in deps if isinstance(deps, list) else []:
        if isinstance(d, dict) and str(d.get("name", "")).startswith("authz dept") and (prefix == "authz_" or RUN in str(d.get("name"))):
            w.admin.call("DELETE", f"/admin/departments/{d['id']}")
    _, bts = w.admin.call("GET", "/board-templates")
    for t in bts if isinstance(bts, list) else []:
        if isinstance(t, dict) and str(t.get("name", "")).startswith("authz") and (prefix == "authz_" or RUN in str(t.get("name"))):
            w.admin.call("DELETE", f"/board-templates/{t['id']}")


if __name__ == "__main__":
    if "--cleanup" in sys.argv:
        cleanup(World(login(ADMIN_USER, ADMIN_PASSWORD), {}, Client("none")), prefix="authz_")
        print("deleted leftover authz_ users, their boards and test board templates")
        sys.exit(0)
    sys.exit(main())
