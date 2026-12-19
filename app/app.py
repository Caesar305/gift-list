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
    price = data.get("price")
    if price in ("", None):
        price = None
    else:
        try:
            price = round(float(price), 2)
        except ValueError:
            raise ValueError("Price must be a number")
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
    }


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
            "ORDER BY side, name COLLATE NOCASE", (year,)))
        gifts = rows(conn.execute(
            "SELECT * FROM gifts WHERE year = ? ORDER BY gift_date, id", (year,)))
        skips = rows(conn.execute("SELECT person_id, occasion FROM skips WHERE year = ?", (year,)))
        occasions = [r[0] for r in conn.execute(
            "SELECT DISTINCT occasion FROM gifts ORDER BY occasion")]
        years = [r[0] for r in conn.execute("SELECT DISTINCT year FROM gifts ORDER BY year")]
    return jsonify(year=year, people=people, gifts=gifts, skips=skips,
                   occasions=occasions, years=years)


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
        cur = conn.execute(
            "INSERT INTO gifts (person_id, year, occasion, item, gift_date, price, store, status, notes) "
            "VALUES (:person_id, :year, :occasion, :item, :gift_date, :price, :store, :status, :notes)", g)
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
        cur = conn.execute(
            "UPDATE gifts SET person_id=:person_id, year=:year, occasion=:occasion, item=:item, "
            "gift_date=:gift_date, price=:price, store=:store, status=:status, notes=:notes WHERE id=:id", g)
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
        }
    resp = jsonify(data)
    resp.headers["Content-Disposition"] = f'attachment; filename="gift-list-{date.today()}.json"'
    return resp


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
    return resp


@app.get("/")
@app.get("/<path:path>")
async def spa(path="index.html"):
    target = STATIC / path
    if path and target.is_file() and STATIC in target.resolve().parents:
        return await send_from_directory(STATIC, path)
    return await send_from_directory(STATIC, "index.html")


init_db()
