import os
import json
import uuid
from datetime import datetime, timezone
from typing import Optional

import certifi
from pymongo import MongoClient, ASCENDING

DEFAULT_DB_NAME = "GateCSE"


def _load_dotenv():
    env_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
    if not os.path.exists(env_path):
        return
    with open(env_path, "r", encoding="utf-8") as f:
        for raw in f:
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v


_load_dotenv()


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


_client: Optional[MongoClient] = None


def get_db():
    global _client
    _load_dotenv()
    uri = os.environ.get("MONGODB_URI")
    if not uri:
        raise RuntimeError(
            "MONGODB_URI is not set. Copy .env.example to .env and configure your MongoDB connection string."
        )
    db_name = os.environ.get("MONGODB_DB_NAME") or DEFAULT_DB_NAME
    if _client is None:
        _client = MongoClient(uri, tlsCAFile=certifi.where(), serverSelectionTimeoutMS=10000)
    return _client[db_name]


def ensure_indexes(db=None):
    if db is None:
        db = get_db()
    db.papers.create_index([("paper_id", ASCENDING)], unique=True)
    db.questions.create_index([("id", ASCENDING)], unique=True)
    db.questions.create_index([("paper_id", ASCENDING), ("question_no", ASCENDING)])
    db.questions.create_index([("subject", ASCENDING)])
    db.users.create_index([("email", ASCENDING)], unique=True)
    db.users.create_index([("user_id", ASCENDING)], unique=True)
    db.user_activity.create_index([("user_id", ASCENDING)], unique=True)
    db.sessions.create_index([("token", ASCENDING)], unique=True)


def seed_admin_user(db=None, activity_json_path: Optional[str] = None) -> Optional[str]:
    """Verify existing DB admin account and ensure its user_activity document exists.
    Admin credentials live strictly inside MongoDB (`users` collection).
    """
    if db is None:
        db = get_db()
    existing = db.users.find_one({"role": "admin"})
    if not existing:
        # Bootstrap only if both ADMIN_EMAIL and ADMIN_PASSWORD env vars are explicitly provided
        env_email = (os.environ.get("ADMIN_EMAIL") or "").strip().lower()
        env_pw = os.environ.get("ADMIN_PASSWORD") or ""
        if not env_email or not env_pw:
            return None
        now = utc_now_iso()
        user_id = f"admin-{uuid.uuid4().hex[:8]}"
        db.users.insert_one({
            "user_id": user_id,
            "name": "Admin",
            "email": env_email,
            "password": env_pw,
            "role": "admin",
            "theme": "light",
            "created_at": now,
            "updated_at": now,
        })
    else:
        user_id = existing["user_id"]

    act_doc = db.user_activity.find_one({"user_id": user_id})
    if not act_doc:
        initial = {"tests": [], "practice": {}, "bookmarks": []}
        if activity_json_path and os.path.exists(activity_json_path):
            try:
                with open(activity_json_path, "r", encoding="utf-8") as f:
                    loaded = json.load(f)
                initial = {
                    "tests": loaded.get("tests") or [],
                    "practice": loaded.get("practice") or {},
                    "bookmarks": loaded.get("bookmarks") or [],
                }
            except Exception:
                pass
        db.user_activity.insert_one({
            "user_id": user_id,
            "tests": initial["tests"],
            "practice": initial["practice"],
            "bookmarks": initial["bookmarks"],
            "updated_at": utc_now_iso(),
        })
    return user_id


def sanitize_user(doc: dict) -> dict:
    return {
        "user_id": doc["user_id"],
        "name": doc.get("name", ""),
        "email": doc["email"],
        "role": doc.get("role", "user"),
        "theme": doc.get("theme", "light"),
        "picture": doc.get("picture", ""),
        "auth_provider": doc.get("auth_provider", "local"),
        "created_at": doc.get("created_at", ""),
    }


def upsert_google_user(email: str, name: str = "", google_sub: str = "", picture: str = "", db=None) -> tuple[Optional[dict], Optional[str]]:
    if db is None:
        db = get_db()
    email_norm = (email or "").strip().lower()
    if not email_norm or "@" not in email_norm:
        return None, "Google account did not provide a valid email."

    now = utc_now_iso()
    existing = db.users.find_one({"email": email_norm})
    if existing:
        updates = {
            "updated_at": now,
            "auth_provider": existing.get("auth_provider") or "google",
        }
        if google_sub:
            updates["google_sub"] = google_sub
        if picture:
            updates["picture"] = picture
        if name and not existing.get("name"):
            updates["name"] = name.strip()
        db.users.update_one({"user_id": existing["user_id"]}, {"$set": updates})
        doc = db.users.find_one({"user_id": existing["user_id"]})
        user_id = doc["user_id"]
    else:
        user_id = f"usr-{uuid.uuid4().hex[:10]}"
        doc = {
            "user_id": user_id,
            "name": (name or email_norm.split("@")[0]).strip(),
            "email": email_norm,
            "password": "",
            "google_sub": google_sub,
            "picture": picture,
            "auth_provider": "google",
            "role": "user",
            "theme": "light",
            "created_at": now,
            "updated_at": now,
        }
        db.users.insert_one(doc)

    if not db.user_activity.find_one({"user_id": user_id}):
        db.user_activity.insert_one({
            "user_id": user_id,
            "tests": [],
            "practice": {},
            "bookmarks": [],
            "updated_at": now,
        })

    return sanitize_user(doc), None


def create_user(email: str, password: str, name: str = "", db=None) -> tuple[Optional[dict], Optional[str]]:
    if db is None:
        db = get_db()
    email_norm = (email or "").strip().lower()
    if not email_norm or "@" not in email_norm:
        return None, "Please enter a valid email address."
    if not password or len(password) < 3:
        return None, "Password must be at least 3 characters."
    if db.users.find_one({"email": email_norm}):
        return None, "An account with this email already exists."

    now = utc_now_iso()
    user_id = f"usr-{uuid.uuid4().hex[:10]}"
    user_doc = {
        "user_id": user_id,
        "name": (name or email_norm.split("@")[0]).strip(),
        "email": email_norm,
        "password": password,  # Plain text storage per explicit user request
        "role": "user",
        "theme": "light",
        "created_at": now,
        "updated_at": now,
    }
    db.users.insert_one(user_doc)
    db.user_activity.insert_one({
        "user_id": user_id,
        "tests": [],
        "practice": {},
        "bookmarks": [],
        "updated_at": now,
    })
    return sanitize_user(user_doc), None


def authenticate_user(email: str, password: str, db=None) -> Optional[dict]:
    if db is None:
        db = get_db()
    email_norm = (email or "").strip().lower()
    doc = db.users.find_one({"email": email_norm})
    if not doc or doc.get("password") != password:
        return None
    return sanitize_user(doc)


def create_session(user_id: str, db=None) -> str:
    if db is None:
        db = get_db()
    token = uuid.uuid4().hex + uuid.uuid4().hex[:16]
    db.sessions.insert_one({
        "token": token,
        "user_id": user_id,
        "created_at": utc_now_iso(),
    })
    return token


def get_user_by_token(token: str, db=None) -> Optional[dict]:
    if not token:
        return None
    if db is None:
        db = get_db()
    sess = db.sessions.find_one({"token": token})
    if not sess:
        return None
    user = db.users.find_one({"user_id": sess["user_id"]})
    return sanitize_user(user) if user else None


def delete_session(token: str, db=None):
    if not token:
        return
    if db is None:
        db = get_db()
    db.sessions.delete_one({"token": token})


def get_user_activity(user_id: str, db=None) -> dict:
    if db is None:
        db = get_db()
    doc = db.user_activity.find_one({"user_id": user_id}, {"_id": 0, "user_id": 0, "updated_at": 0})
    if not doc:
        return {"tests": [], "practice": {}, "bookmarks": []}
    return {
        "tests": doc.get("tests") or [],
        "practice": doc.get("practice") or {},
        "bookmarks": doc.get("bookmarks") or [],
    }


def save_user_activity(user_id: str, payload: dict, db=None) -> dict:
    if db is None:
        db = get_db()
    clean = {
        "tests": payload.get("tests") if isinstance(payload.get("tests"), list) else [],
        "practice": payload.get("practice") if isinstance(payload.get("practice"), dict) else {},
        "bookmarks": payload.get("bookmarks") if isinstance(payload.get("bookmarks"), list) else [],
    }
    db.user_activity.update_one(
        {"user_id": user_id},
        {"$set": {**clean, "updated_at": utc_now_iso()}},
        upsert=True,
    )
    return clean


def update_user_settings(
    user_id: str,
    theme: Optional[str] = None,
    email: Optional[str] = None,
    new_password: Optional[str] = None,
    name: Optional[str] = None,
    db=None,
) -> tuple[Optional[dict], Optional[str]]:
    if db is None:
        db = get_db()
    user = db.users.find_one({"user_id": user_id})
    if not user:
        return None, "User not found."

    updates = {"updated_at": utc_now_iso()}
    if theme in ("light", "dark"):
        updates["theme"] = theme
    if name is not None and name.strip():
        updates["name"] = name.strip()
    if email is not None and email.strip():
        email_norm = email.strip().lower()
        if "@" not in email_norm:
            return None, "Invalid email format."
        if email_norm != user["email"] and db.users.find_one({"email": email_norm}):
            return None, "That email is already registered to another account."
        updates["email"] = email_norm
    if new_password is not None and new_password != "":
        if len(new_password) < 3:
            return None, "New password must be at least 3 characters."
        updates["password"] = new_password  # Stored plain text per explicit requirement

    db.users.update_one({"user_id": user_id}, {"$set": updates})
    updated = db.users.find_one({"user_id": user_id})
    return sanitize_user(updated), None


def list_all_users_for_admin(db=None) -> list[dict]:
    if db is None:
        db = get_db()
    users = list(db.users.find({}, {"_id": 0}).sort("created_at", 1))
    acts = {
        a["user_id"]: a
        for a in db.user_activity.find({}, {"_id": 0})
    }
    rows = []
    for u in users:
        act = acts.get(u["user_id"], {})
        tests = act.get("tests") or []
        practice = act.get("practice") or {}
        bookmarks = act.get("bookmarks") or []
        solved_count = sum(1 for p in practice.values() if isinstance(p, dict) and p.get("status") == "solved")
        rows.append({
            "user_id": u["user_id"],
            "name": u.get("name", ""),
            "email": u["email"],
            "password": u.get("password", ""),  # Visible in admin view per explicit user request
            "role": u.get("role", "user"),
            "theme": u.get("theme", "light"),
            "created_at": u.get("created_at", ""),
            "updated_at": u.get("updated_at", ""),
            "tests_count": len(tests),
            "practiced_count": len(practice),
            "solved_count": solved_count,
            "bookmarks_count": len(bookmarks),
        })
    return rows
