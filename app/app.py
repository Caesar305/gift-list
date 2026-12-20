"""Gift List: who we buy for, what we got them, by year."""
import hmac
import os
import sqlite3
import time
from datetime import date
from functools import wraps
from pathlib import Path

from quart import Quart, jsonify, request, send_from_directory, session

DB_PATH = os.environ.get("DB_PATH", "/data/gifts.db")
APP_PASSWORD = os.environ.get("APP_PASSWORD", "")
STATIC = Path(__file__).parent / "static"

SIDES = {"us", "caesar", "sarah", "both"}
STATUSES = ["idea", "bought", "wrapped", "given"]

app = Quart(__name__, static_folder=None)
app.secret_key = os.environ.get("SECRET_KEY") or os.urandom(32)
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.environ.get("COOKIE_SECURE", "true") == "true",
    PERMANENT_SESSION_LIFETIME=60 * 60 * 24 * 180,
)

SCHEMA = """
CREATE TABLE IF NOT EXISTS people (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  side TEXT NOT NULL DEFAULT 'caesar',
  relationship TEXT NOT NULL DEFAULT '',
  birthday TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS gifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  year INTEGER NOT NULL,
  occasion TEXT NOT NULL DEFAULT 'Christmas',
  item TEXT NOT NULL,
  gift_date TEXT NOT NULL DEFAULT '',
  price REAL,
  store TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'bought',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS gifts_year ON gifts(year);
CREATE INDEX IF NOT EXISTS gifts_person ON gifts(person_id);
CREATE TABLE IF NOT EXISTS skips (
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  year INTEGER NOT NULL,
  occasion TEXT NOT NULL,
  PRIMARY KEY (person_id, year, occasion)
);
CREATE TABLE IF NOT EXISTS exchanges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  year INTEGER NOT NULL,
  name TEXT NOT NULL,
  occasion TEXT NOT NULL DEFAULT 'Christmas',
  budget REAL,
  exchange_date TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  caesar_drew INTEGER,
  sarah_drew INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS exchanges_year ON exchanges(year);
CREATE TABLE IF NOT EXISTS exchange_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exchange_id INTEGER NOT NULL REFERENCES exchanges(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  person_id INTEGER REFERENCES people(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS members_exchange ON exchange_members(exchange_id);
CREATE TABLE IF NOT EXISTS wishes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES exchange_members(id) ON DELETE CASCADE,
  item TEXT NOT NULL,
  link TEXT NOT NULL DEFAULT '',
  price REAL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS wishes_member ON wishes(member_id);
"""


def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db():
    Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
    with db() as conn:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.executescript(SCHEMA)
        cols = {r[1] for r in conn.execute("PRAGMA table_info(gifts)")}
        if "exchange_id" not in cols:
            conn.execute("ALTER TABLE gifts ADD COLUMN exchange_id INTEGER REFERENCES exchanges(id) ON DELETE SET NULL")


def rows(cur):
    return [dict(r) for r in cur.fetchall()]


def login_required(fn):
    @wraps(fn)
    async def wrapper(*a, **kw):
        if not session.get("ok"):
            return jsonify(error="login required"), 401
        return await fn(*a, **kw)
    return wrapper


def bad(msg, code=400):
    return jsonify(error=msg), code


def clean_person(data):
    name = (data.get("name") or "").strip()
    if not name:
        raise ValueError("Name is required")
    side = data.get("side") or "caesar"
    if side not in SIDES:
        raise ValueError("Bad side")
    return {
        "name": name[:120],
        "side": side,
        "relationship": (data.get("relationship") or "").strip()[:80],
        "birthday": (data.get("birthday") or "").strip()[:10],
        "notes": (data.get("notes") or "").strip()[:2000],
        "active": 1 if data.get("active", True) else 0,
    }


def parse_price(price):
    if price in ("", None):
        return None
    try:
        return round(float(price), 2)
    except (TypeError, ValueError):
        raise ValueError("Price must be a number")


def opt_int(v):
    if v in ("", None, 0, "0"):
        return None
    try:
        return int(v)
    except (TypeError, ValueError):
        raise ValueError("Bad id")


def clean_gift(data):
    item = (data.get("item") or "").strip()
    if not item:
        raise ValueError("Item is required")
    try:
        year = int(data.get("year"))
        person_id = int(data.get("person_id"))
    except (TypeError, ValueError):
        raise ValueError("Person and year are required")
    if not 1990 <= year <= 2200:
        raise ValueError("Bad year")
    status = data.get("status") or "bought"
    if status not in STATUSES:
        raise ValueError("Bad status")
    price = parse_price(data.get("price"))
    return {
        "person_id": person_id,
        "year": year,
        "occasion": (data.get("occasion") or "Christmas").strip()[:60] or "Christmas",
        "item": item[:300],
        "gift_date": (data.get("gift_date") or "").strip()[:10],
        "price": price,
        "store": (data.get("store") or "").strip()[:300],
        "status": status,
        "notes": (data.get("notes") or "").strip()[:2000],
        "exchange_id": opt_int(data.get("exchange_id")),
    }


def check_exchange(conn, g):
    if g["exchange_id"] and not conn.execute(
            "SELECT 1 FROM exchanges WHERE id = ?", (g["exchange_id"],)).fetchone():
        raise ValueError("Unknown Secret Santa")


# ---------- auth ----------

_fails: dict = {}


@app.post("/api/login")
async def login():
    ip = request.headers.get("X-Forwarded-For", request.remote_addr or "").split(",")[0].strip()
    now = time.time()
    recent = [t for t in _fails.get(ip, []) if now - t < 900]
    if len(recent) >= 10:
        return bad("Too many tries, wait 15 minutes", 429)
    data = await request.get_json(silent=True) or {}
    pw = data.get("password") or ""
    if not APP_PASSWORD or not hmac.compare_digest(pw.encode(), APP_PASSWORD.encode()):
        recent.append(now)
        _fails[ip] = recent
        return bad("Wrong password", 401)
    _fails.pop(ip, None)
    session.permanent = True
    session["ok"] = True
    return jsonify(ok=True)


@app.post("/api/logout")
async def logout():
    session.clear()
    return jsonify(ok=True)


@app.get("/api/me")
async def me():
    return jsonify(ok=bool(session.get("ok")))


# ---------- people ----------

@app.get("/api/people")
@login_required
async def list_people():
    with db() as conn:
        people = rows(conn.execute(
            "SELECT p.*, (SELECT COUNT(*) FROM gifts g WHERE g.person_id = p.id) AS gift_count "
            "FROM people p ORDER BY p.active DESC, p.side, p.name COLLATE NOCASE"))
    return jsonify(people)


@app.post("/api/people")
@login_required
async def create_person():
    try:
        p = clean_person(await request.get_json() or {})
    except ValueError as e:
        return bad(str(e))
    with db() as conn:
        cur = conn.execute(
            "INSERT INTO people (name, side, relationship, birthday, notes, active) "
            "VALUES (:name, :side, :relationship, :birthday, :notes, :active)", p)
        p["id"] = cur.lastrowid
    return jsonify(p), 201


@app.get("/api/people/<int:pid>")
@login_required
async def get_person(pid):
    with db() as conn:
        p = conn.execute("SELECT * FROM people WHERE id = ?", (pid,)).fetchone()
        if not p:
            return bad("Not found", 404)
        gifts = rows(conn.execute(
            "SELECT * FROM gifts WHERE person_id = ? ORDER BY year DESC, gift_date DESC, id DESC", (pid,)))
    return jsonify(person=dict(p), gifts=gifts)


@app.put("/api/people/<int:pid>")
@login_required
async def update_person(pid):
    try:
        p = clean_person(await request.get_json() or {})
    except ValueError as e:
        return bad(str(e))
    p["id"] = pid
    with db() as conn:
        cur = conn.execute(
            "UPDATE people SET name=:name, side=:side, relationship=:relationship, birthday=:birthday, "
            "notes=:notes, active=:active WHERE id=:id", p)
        if not cur.rowcount:
            return bad("Not found", 404)
    return jsonify(p)


@app.delete("/api/people/<int:pid>")
@login_required
async def delete_person(pid):
    with db() as conn:
        conn.execute("DELETE FROM people WHERE id = ?", (pid,))
    return jsonify(ok=True)


# ---------- gifts ----------

@app.get("/api/year/<int:year>")
@login_required
async def year_view(year):
    with db() as conn:
        people = rows(conn.execute(
            "SELECT * FROM people WHERE active = 1 OR id IN (SELECT person_id FROM gifts WHERE year = ?) "
            "OR id IN (SELECT m.person_id FROM exchange_members m JOIN exchanges e ON e.id = m.exchange_id "
            "          WHERE e.year = ? AND m.id IN (e.caesar_drew, e.sarah_drew)) "
            "ORDER BY side, name COLLATE NOCASE", (year, year)))
        gifts = rows(conn.execute(
            "SELECT * FROM gifts WHERE year = ? ORDER BY gift_date, id", (year,)))
        skips = rows(conn.execute("SELECT person_id, occasion FROM skips WHERE year = ?", (year,)))
        occasions = [r[0] for r in conn.execute(
            "SELECT DISTINCT occasion FROM gifts ORDER BY occasion")]
        years = [r[0] for r in conn.execute("SELECT DISTINCT year FROM gifts ORDER BY year")]
        exchanges = rows(conn.execute(
            "SELECT id, name, occasion FROM exchanges WHERE year = ? ORDER BY id", (year,)))
        santa = rows(conn.execute(
            "SELECT m.person_id, m.exchange_id, e.occasion FROM exchange_members m "
            "JOIN exchanges e ON e.id = m.exchange_id WHERE e.year = ? AND m.person_id IS NOT NULL", (year,)))
    return jsonify(year=year, people=people, gifts=gifts, skips=skips,
                   occasions=occasions, years=years, exchanges=exchanges, santa=santa)


@app.post("/api/gifts")
@login_required
async def create_gift():
    try:
        g = clean_gift(await request.get_json() or {})
    except ValueError as e:
        return bad(str(e))
    with db() as conn:
        if not conn.execute("SELECT 1 FROM people WHERE id = ?", (g["person_id"],)).fetchone():
            return bad("Unknown person")
        try:
            check_exchange(conn, g)
        except ValueError as e:
            return bad(str(e))
        cur = conn.execute(
            "INSERT INTO gifts (person_id, year, occasion, item, gift_date, price, store, status, notes, exchange_id) "
            "VALUES (:person_id, :year, :occasion, :item, :gift_date, :price, :store, :status, :notes, :exchange_id)", g)
        g["id"] = cur.lastrowid
        conn.execute("DELETE FROM skips WHERE person_id=? AND year=? AND occasion=?",
                     (g["person_id"], g["year"], g["occasion"]))
    return jsonify(g), 201


@app.put("/api/gifts/<int:gid>")
@login_required
async def update_gift(gid):
    try:
        g = clean_gift(await request.get_json() or {})
    except ValueError as e:
        return bad(str(e))
    g["id"] = gid
    with db() as conn:
        try:
            check_exchange(conn, g)
        except ValueError as e:
            return bad(str(e))
        cur = conn.execute(
            "UPDATE gifts SET person_id=:person_id, year=:year, occasion=:occasion, item=:item, "
            "gift_date=:gift_date, price=:price, store=:store, status=:status, notes=:notes, "
            "exchange_id=:exchange_id WHERE id=:id", g)
        if not cur.rowcount:
            return bad("Not found", 404)
    return jsonify(g)


@app.delete("/api/gifts/<int:gid>")
@login_required
async def delete_gift(gid):
    with db() as conn:
        conn.execute("DELETE FROM gifts WHERE id = ?", (gid,))
    return jsonify(ok=True)


@app.post("/api/skips")
@login_required
async def toggle_skip():
    data = await request.get_json() or {}
    try:
        pid, year = int(data["person_id"]), int(data["year"])
    except (KeyError, TypeError, ValueError):
        return bad("person_id and year required")
    occasion = (data.get("occasion") or "Christmas").strip()[:60]
    with db() as conn:
        if data.get("skip"):
            conn.execute("INSERT OR IGNORE INTO skips (person_id, year, occasion) VALUES (?, ?, ?)",
                         (pid, year, occasion))
        else:
            conn.execute("DELETE FROM skips WHERE person_id=? AND year=? AND occasion=?",
                         (pid, year, occasion))
    return jsonify(ok=True)


@app.get("/api/export")
@login_required
async def export():
    with db() as conn:
        data = {
            "exported": date.today().isoformat(),
            "people": rows(conn.execute("SELECT * FROM people")),
            "gifts": rows(conn.execute("SELECT * FROM gifts")),
            "skips": rows(conn.execute("SELECT * FROM skips")),
            "exchanges": rows(conn.execute("SELECT * FROM exchanges")),
            "exchange_members": rows(conn.execute("SELECT * FROM exchange_members")),
            "wishes": rows(conn.execute("SELECT * FROM wishes")),
        }
    resp = jsonify(data)
    resp.headers["Content-Disposition"] = f'attachment; filename="gift-list-{date.today()}.json"'
    return resp


# ---------- secret santa ----------

def match_person(conn, name):
    """Link a member name to a person: exact name, else a unique first-name match."""
    hit = conn.execute("SELECT id FROM people WHERE name = ? COLLATE NOCASE", (name,)).fetchall()
    if len(hit) == 1:
        return hit[0][0]
    hit = [r[0] for r in conn.execute("SELECT id, name FROM people").fetchall()
           if r[1].split()[0].lower() == name.split()[0].lower()]
    return hit[0] if len(hit) == 1 else None


def exchange_payload(conn, ex):
    ex = dict(ex)
    ex["members"] = rows(conn.execute(
        "SELECT m.*, p.name AS person_name, p.side AS person_side FROM exchange_members m "
        "LEFT JOIN people p ON p.id = m.person_id WHERE m.exchange_id = ? ORDER BY m.name COLLATE NOCASE",
        (ex["id"],)))
    ids = [m["id"] for m in ex["members"]]
    wishes = rows(conn.execute(
        f"SELECT * FROM wishes WHERE member_id IN ({','.join('?' * len(ids))}) ORDER BY id", ids)) if ids else []
    for m in ex["members"]:
        m["wishes"] = [w for w in wishes if w["member_id"] == m["id"]]
    pids = [m["person_id"] for m in ex["members"] if m["person_id"]]
    gifts = rows(conn.execute(
        f"SELECT * FROM gifts WHERE year = ? AND occasion = ? AND person_id IN ({','.join('?' * len(pids))}) "
        "ORDER BY id", [ex["year"], ex["occasion"], *pids])) if pids else []
    for m in ex["members"]:
        mine = [g for g in gifts if g["person_id"] == m["person_id"]]
        m["santa_gifts"] = [g for g in mine if g["exchange_id"] == ex["id"]]
        m["direct_gifts"] = [g for g in mine if not g["exchange_id"]]
    return ex


def clean_exchange(data):
    name = (data.get("name") or "").strip()
    if not name:
        raise ValueError("Name is required")
    try:
        year = int(data.get("year"))
    except (TypeError, ValueError):
        raise ValueError("Year is required")
    members = data.get("members") or []
    if isinstance(members, str):
        members = members.splitlines()
    seen, clean = set(), []
    for m in members:
        m = (m or "").strip()[:120]
        if m and m.lower() not in seen:
            seen.add(m.lower())
            clean.append(m)
    return {
        "year": year,
        "name": name[:120],
        "occasion": (data.get("occasion") or "Christmas").strip()[:60] or "Christmas",
        "budget": parse_price(data.get("budget")),
        "exchange_date": (data.get("exchange_date") or "").strip()[:10],
        "link": (data.get("link") or "").strip()[:500],
        "notes": (data.get("notes") or "").strip()[:2000],
        "members": clean,
        "caesar_drew": (data.get("caesar_drew") or "").strip().lower(),
        "sarah_drew": (data.get("sarah_drew") or "").strip().lower(),
    }


def ensure_drawn_people(conn, eid):
    """Whoever Caesar or Sarah drew needs a person row so their gift has somewhere to go.
    New ones start inactive: they show up on By year only in years they are drawn or get a gift."""
    ex = conn.execute("SELECT name, caesar_drew, sarah_drew FROM exchanges WHERE id = ?", (eid,)).fetchone()
    for mid in (ex["caesar_drew"], ex["sarah_drew"]):
        if not mid:
            continue
        m = conn.execute("SELECT name, person_id FROM exchange_members WHERE id = ?", (mid,)).fetchone()
        if m and not m["person_id"]:
            pid = conn.execute("INSERT INTO people (name, side, notes, active) VALUES (?, 'caesar', ?, 0)",
                               (m["name"], f"Added from {ex['name']}")).lastrowid
            conn.execute("UPDATE exchange_members SET person_id = ? WHERE id = ?", (pid, mid))


def save_exchange(conn, eid, ex):
    existing = {r["name"].lower(): r["id"] for r in conn.execute(
        "SELECT id, name FROM exchange_members WHERE exchange_id = ?", (eid,)).fetchall()}
    keep = {}
    for name in ex["members"]:
        mid = existing.get(name.lower())
        if mid:
            conn.execute("UPDATE exchange_members SET name = ? WHERE id = ?", (name, mid))
        else:
            mid = conn.execute("INSERT INTO exchange_members (exchange_id, name, person_id) VALUES (?, ?, ?)",
                               (eid, name, match_person(conn, name))).lastrowid
        keep[name.lower()] = mid
    gone = [mid for n, mid in existing.items() if n not in keep]
    if gone:
        conn.execute(f"DELETE FROM exchange_members WHERE id IN ({','.join('?' * len(gone))})", gone)
    for who in ("caesar_drew", "sarah_drew"):
        if ex[who] and ex[who] not in keep:
            raise ValueError(f"{ex[who].title()} is not in the member list")
    conn.execute(
        "UPDATE exchanges SET year=?, name=?, occasion=?, budget=?, exchange_date=?, link=?, notes=?, "
        "caesar_drew=?, sarah_drew=? WHERE id=?",
        (ex["year"], ex["name"], ex["occasion"], ex["budget"], ex["exchange_date"], ex["link"], ex["notes"],
         keep.get(ex["caesar_drew"]), keep.get(ex["sarah_drew"]), eid))
    ensure_drawn_people(conn, eid)


@app.get("/api/exchanges")
@login_required
async def list_exchanges():
    try:
        year = int(request.args.get("year") or date.today().year)
    except ValueError:
        return bad("Bad year")
    with db() as conn:
        exs = conn.execute("SELECT * FROM exchanges WHERE year = ? ORDER BY id", (year,)).fetchall()
        years = [r[0] for r in conn.execute("SELECT DISTINCT year FROM exchanges ORDER BY year")]
        return jsonify(year=year, years=years, exchanges=[exchange_payload(conn, e) for e in exs])


@app.post("/api/exchanges")
@login_required
async def create_exchange():
    try:
        ex = clean_exchange(await request.get_json() or {})
        with db() as conn:
            eid = conn.execute("INSERT INTO exchanges (year, name) VALUES (?, ?)", (ex["year"], ex["name"])).lastrowid
            save_exchange(conn, eid, ex)
    except ValueError as e:
        return bad(str(e))
    return jsonify(id=eid), 201


@app.put("/api/exchanges/<int:eid>")
@login_required
async def update_exchange(eid):
    try:
        ex = clean_exchange(await request.get_json() or {})
        with db() as conn:
            if not conn.execute("SELECT 1 FROM exchanges WHERE id = ?", (eid,)).fetchone():
                return bad("Not found", 404)
            save_exchange(conn, eid, ex)
    except ValueError as e:
        return bad(str(e))
    return jsonify(id=eid)


@app.delete("/api/exchanges/<int:eid>")
@login_required
async def delete_exchange(eid):
    with db() as conn:
        conn.execute("UPDATE gifts SET exchange_id = NULL WHERE exchange_id = ?", (eid,))
        conn.execute("DELETE FROM exchanges WHERE id = ?", (eid,))
    return jsonify(ok=True)


@app.put("/api/exchange-members/<int:mid>")
@login_required
async def link_member(mid):
    """Link a member to a person: {"person_id": N}, {"create": true, "side": "caesar"} or {"person_id": null}."""
    data = await request.get_json() or {}
    with db() as conn:
        m = conn.execute("SELECT * FROM exchange_members WHERE id = ?", (mid,)).fetchone()
        if not m:
            return bad("Not found", 404)
        if data.get("create"):
            side = data.get("side") or "caesar"
            if side not in SIDES:
                return bad("Bad side")
            ex = conn.execute("SELECT name FROM exchanges WHERE id = ?", (m["exchange_id"],)).fetchone()
            pid = conn.execute(
                "INSERT INTO people (name, side, notes, active) VALUES (?, ?, ?, 0)",
                (m["name"], side, f"Added from {ex['name']}")).lastrowid
        else:
            try:
                pid = opt_int(data.get("person_id"))
            except ValueError as e:
                return bad(str(e))
            if pid and not conn.execute("SELECT 1 FROM people WHERE id = ?", (pid,)).fetchone():
                return bad("Unknown person")
        conn.execute("UPDATE exchange_members SET person_id = ? WHERE id = ?", (pid, mid))
    return jsonify(id=mid, person_id=pid)


def clean_wish(data):
    item = (data.get("item") or "").strip()
    if not item:
        raise ValueError("Item is required")
    return {
        "item": item[:300],
        "link": (data.get("link") or "").strip()[:500],
        "price": parse_price(data.get("price")),
        "notes": (data.get("notes") or "").strip()[:1000],
    }


@app.post("/api/wishes")
@login_required
async def create_wish():
    data = await request.get_json() or {}
    try:
        w = clean_wish(data)
        w["member_id"] = int(data.get("member_id"))
    except (TypeError, ValueError) as e:
        return bad(str(e) if isinstance(e, ValueError) and str(e) else "member_id required")
    with db() as conn:
        if not conn.execute("SELECT 1 FROM exchange_members WHERE id = ?", (w["member_id"],)).fetchone():
            return bad("Unknown member")
        w["id"] = conn.execute(
            "INSERT INTO wishes (member_id, item, link, price, notes) VALUES (:member_id, :item, :link, :price, :notes)",
            w).lastrowid
    return jsonify(w), 201


@app.put("/api/wishes/<int:wid>")
@login_required
async def update_wish(wid):
    try:
        w = clean_wish(await request.get_json() or {})
    except ValueError as e:
        return bad(str(e))
    w["id"] = wid
    with db() as conn:
        if not conn.execute("UPDATE wishes SET item=:item, link=:link, price=:price, notes=:notes WHERE id=:id",
                            w).rowcount:
            return bad("Not found", 404)
    return jsonify(w)


@app.delete("/api/wishes/<int:wid>")
@login_required
async def delete_wish(wid):
    with db() as conn:
        conn.execute("DELETE FROM wishes WHERE id = ?", (wid,))
    return jsonify(ok=True)


# ---------- misc ----------

@app.get("/health")
async def health():
    with db() as conn:
        conn.execute("SELECT 1").fetchone()
    return jsonify(status="ok", version=os.environ.get("APP_VERSION", "dev"))


@app.after_request
async def headers(resp):
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Referrer-Policy"] = "same-origin"
    resp.headers["X-Frame-Options"] = "DENY"
    if request.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"
    else:
        # revalidate HTML/JS/CSS on every load so a release never mixes old JS with new HTML
        resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.get("/")
@app.get("/<path:path>")
async def spa(path="index.html"):
    target = STATIC / path
    if path and target.is_file() and STATIC in target.resolve().parents:
        return await send_from_directory(STATIC, path)
    return await send_from_directory(STATIC, "index.html")


init_db()
