import json
import os
import http.cookies
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

from db_mongo import (
    get_db,
    ensure_indexes,
    seed_admin_user,
    create_user,
    authenticate_user,
    create_session,
    get_user_by_token,
    delete_session,
    get_user_activity,
    save_user_activity,
    update_user_settings,
    list_all_users_for_admin,
)

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(ROOT_DIR, "data")
ACTIVITY_FILE = os.path.join(DATA_DIR, "user_activity.json")
ALL_QUESTIONS_FILE = os.path.join(ROOT_DIR, "json", "all_questions.json")

_QUESTIONS_CACHE = None


def init_storage():
    os.makedirs(DATA_DIR, exist_ok=True)
    if not os.path.exists(ACTIVITY_FILE):
        with open(ACTIVITY_FILE, "w", encoding="utf-8") as f:
            json.dump({"tests": [], "practice": {}, "bookmarks": []}, f, indent=2)
    try:
        db = get_db()
        ensure_indexes(db)
        seed_admin_user(db, activity_json_path=ACTIVITY_FILE)
        print("MongoDB connected and indexes verified.")
    except Exception as e:
        print(f"Warning: MongoDB init deferred/failed: {e}")


def load_questions_payload():
    global _QUESTIONS_CACHE
    if _QUESTIONS_CACHE is not None:
        return _QUESTIONS_CACHE
    try:
        db = get_db()
        qs = list(db.questions.find({}, {"_id": 0}).sort([("year", 1), ("paper", 1), ("question_no", 1)]))
        if qs:
            subjects = {}
            papers = set()
            for q in qs:
                s = q.get("subject", "General")
                subjects[s] = subjects.get(s, 0) + 1
                if q.get("paper"):
                    papers.add(q["paper"])
            _QUESTIONS_CACHE = {
                "total_papers": len(papers),
                "total_questions": len(qs),
                "subjects": dict(sorted(subjects.items())),
                "questions": qs,
            }
            return _QUESTIONS_CACHE
    except Exception as e:
        print(f"MongoDB /api/questions fallback to JSON: {e}")

    with open(ALL_QUESTIONS_FILE, "r", encoding="utf-8") as f:
        _QUESTIONS_CACHE = json.load(f)
    return _QUESTIONS_CACHE


class GateHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT_DIR, **kwargs)

    def log_message(self, format, *args):
        pass

    def _send_json(self, code, payload, extra_headers=None):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for k, v in extra_headers:
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self):
        length = int(self.headers.get("Content-Length", "0") or 0)
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return None

    def _get_token(self):
        auth = self.headers.get("Authorization", "")
        if auth.lower().startswith("bearer "):
            return auth[7:].strip()
        cookie_hdr = self.headers.get("Cookie", "")
        if cookie_hdr:
            c = http.cookies.SimpleCookie()
            try:
                c.load(cookie_hdr)
                if "gate_token" in c:
                    return c["gate_token"].value
            except Exception:
                pass
        return None

    def _current_user(self):
        token = self._get_token()
        if not token:
            return None
        try:
            return get_user_by_token(token)
        except Exception:
            return None

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/":
            self.path = "/web/index.html"
            return super().do_GET()

        if path == "/api/questions":
            try:
                payload = load_questions_payload()
                return self._send_json(200, payload)
            except Exception as e:
                return self._send_json(500, {"error": str(e)})

        if path == "/api/auth/me":
            user = self._current_user()
            if not user:
                return self._send_json(200, {"user": None, "activity": None})
            act = get_user_activity(user["user_id"])
            return self._send_json(200, {"user": user, "activity": act})

        if path == "/api/activity":
            user = self._current_user()
            if user:
                act = get_user_activity(user["user_id"])
                return self._send_json(200, act)
            return self._send_json(200, {"tests": [], "practice": {}, "bookmarks": [], "guest": True})

        if path == "/api/admin/users":
            user = self._current_user()
            if not user or user.get("role") != "admin":
                return self._send_json(403, {"error": "Admin access required."})
            rows = list_all_users_for_admin()
            return self._send_json(200, {"users": rows})

        if path == "/api/papers":
            try:
                payload = load_questions_payload()
                pmap = {}
                for q in payload.get("questions", []):
                    pid = q.get("paper")
                    if not pid:
                        continue
                    if pid not in pmap:
                        pmap[pid] = {
                            "id": pid,
                            "paper": pid.replace("_", " "),
                            "year": q.get("year") or 0,
                            "total_questions": 0,
                            "has_answers": 0,
                        }
                    pmap[pid]["total_questions"] += 1
                    if q.get("answer"):
                        pmap[pid]["has_answers"] += 1
                papers_list = sorted(pmap.values(), key=lambda x: (x["year"], x["id"]))
                return self._send_json(200, {"papers": papers_list})
            except Exception as e:
                return self._send_json(500, {"error": str(e)})

        return super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        data = self._read_json_body()
        if data is None:
            return self._send_json(400, {"error": "Invalid JSON payload"})

        if path == "/api/auth/signup":
            user, err = create_user(
                email=data.get("email", ""),
                password=data.get("password", ""),
                name=data.get("name", ""),
            )
            if err:
                return self._send_json(400, {"error": err})
            token = create_session(user["user_id"])
            act = get_user_activity(user["user_id"])
            cookie = f"gate_token={token}; Path=/; SameSite=Lax; Max-Age=2592000"
            return self._send_json(200, {"ok": True, "user": user, "token": token, "activity": act}, [("Set-Cookie", cookie)])

        if path == "/api/auth/login":
            user = authenticate_user(data.get("email", ""), data.get("password", ""))
            if not user:
                return self._send_json(401, {"error": "Invalid email or password."})
            token = create_session(user["user_id"])
            act = get_user_activity(user["user_id"])
            cookie = f"gate_token={token}; Path=/; SameSite=Lax; Max-Age=2592000"
            return self._send_json(200, {"ok": True, "user": user, "token": token, "activity": act}, [("Set-Cookie", cookie)])

        if path == "/api/auth/logout":
            token = self._get_token()
            if token:
                delete_session(token)
            cookie = "gate_token=; Path=/; SameSite=Lax; Max-Age=0"
            return self._send_json(200, {"ok": True}, [("Set-Cookie", cookie)])

        if path == "/api/activity":
            user = self._current_user()
            if not user:
                return self._send_json(401, {"error": "Please sign in to save your progress."})
            saved = save_user_activity(user["user_id"], data)
            return self._send_json(200, {"ok": True, "activity": saved})

        if path == "/api/settings":
            user = self._current_user()
            if not user:
                return self._send_json(401, {"error": "Please sign in first."})
            updated, err = update_user_settings(
                user_id=user["user_id"],
                theme=data.get("theme"),
                email=data.get("email"),
                new_password=data.get("new_password"),
                name=data.get("name"),
            )
            if err:
                return self._send_json(400, {"error": err})
            return self._send_json(200, {"ok": True, "user": updated})

        if path == "/api/admin/users/update":
            admin = self._current_user()
            if not admin or admin.get("role") != "admin":
                return self._send_json(403, {"error": "Admin access required."})
            target_id = data.get("user_id", "")
            updated, err = update_user_settings(
                user_id=target_id,
                email=data.get("email"),
                new_password=data.get("new_password"),
                name=data.get("name"),
            )
            if err:
                return self._send_json(400, {"error": err})
            return self._send_json(200, {"ok": True, "user": updated})

        return self._send_json(404, {"error": "Not found"})


def main():
    init_storage()
    port = int(os.environ.get("PORT", 8000))
    server = ThreadingHTTPServer(("127.0.0.1", port), GateHandler)
    print(f"GATE Simulator running at http://127.0.0.1:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
