import base64
import json
import os
import time
import urllib.request
import urllib.error
import http.cookies
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, quote

from db_mongo import (
    get_db,
    ensure_indexes,
    seed_admin_user,
    create_user,
    authenticate_user,
    upsert_google_user,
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
_B2_AUTH_CACHE = {"token": None, "download_url": None, "expires_at": 0}


def _get_b2_auth(force_refresh=False):
    bucket = os.environ.get("BucketName")
    kid = os.environ.get("keyID")
    akey = os.environ.get("applicationKey")
    if not (bucket and kid and akey):
        return None, None, None

    now = time.time()
    if not force_refresh and _B2_AUTH_CACHE["token"] and now < _B2_AUTH_CACHE["expires_at"]:
        return bucket, _B2_AUTH_CACHE["download_url"], _B2_AUTH_CACHE["token"]

    creds = base64.b64encode(f"{kid}:{akey}".encode("utf-8")).decode("ascii")
    req = urllib.request.Request(
        "https://api.backblazeb2.com/b2api/v2/b2_authorize_account",
        headers={"Authorization": f"Basic {creds}"},
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    _B2_AUTH_CACHE["token"] = data["authorizationToken"]
    _B2_AUTH_CACHE["download_url"] = data["downloadUrl"]
    _B2_AUTH_CACHE["expires_at"] = now + 12 * 3600
    return bucket, _B2_AUTH_CACHE["download_url"], _B2_AUTH_CACHE["token"]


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

    def do_HEAD(self):
        return self._serve_get(send_body=False)

    def do_GET(self):
        return self._serve_get(send_body=True)

    def _serve_get(self, send_body=True):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/":
            self.path = "/web/index.html"
            return super().do_GET() if send_body else super().do_HEAD()

        if path == "/favicon.ico":
            self.path = "/web/favicon.ico"
            return super().do_GET() if send_body else super().do_HEAD() if send_body else super().do_HEAD()

        if path in ("/privacy", "/privacy/"):
            self.path = "/web/privacy.html"
            return super().do_GET() if send_body else super().do_HEAD() if send_body else super().do_HEAD()

        if path in ("/terms", "/terms/"):
            self.path = "/web/terms.html"
            return super().do_GET() if send_body else super().do_HEAD() if send_body else super().do_HEAD()

        if path == "/robots.txt":
            host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or "localhost:8000"
            proto = self.headers.get("X-Forwarded-Proto") or ("http" if host.startswith("localhost") or host.startswith("127.") else "https")
            body = (
                "User-agent: *\n"
                "Allow: /\n"
                "Disallow: /api/\n\n"
                f"Sitemap: {proto}://{host}/sitemap.xml\n"
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if send_body:
                self.wfile.write(body)
            return

        if path == "/sitemap.xml":
            host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or "localhost:8000"
            proto = self.headers.get("X-Forwarded-Proto") or ("http" if host.startswith("localhost") or host.startswith("127.") else "https")
            base = f"{proto}://{host}"
            body = (
                '<?xml version="1.0" encoding="UTF-8"?>\n'
                '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
                f'  <url><loc>{base}/</loc><changefreq>weekly</changefreq><priority>1.0</priority></url>\n'
                f'  <url><loc>{base}/privacy</loc><changefreq>monthly</changefreq><priority>0.3</priority></url>\n'
                f'  <url><loc>{base}/terms</loc><changefreq>monthly</changefreq><priority>0.3</priority></url>\n'
                '</urlset>\n'
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/xml; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if send_body:
                self.wfile.write(body)
            return

        gsc_file = (os.environ.get("GOOGLE_SITE_VERIFICATION_FILE") or "").strip().lstrip("/")
        if gsc_file and path == f"/{gsc_file}":
            body = f"google-site-verification: {gsc_file}\n".encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if send_body:
                self.wfile.write(body)
            return

        if path == "/api/auth/config":
            return self._send_json(200, {
                "google_client_id": (os.environ.get("GOOGLE_CLIENT_ID") or "").strip()
            })

        if path.startswith("/images/"):
            bucket, dl_url, b2_token = _get_b2_auth()
            if bucket and dl_url and b2_token:
                rel_path = path.lstrip("/")
                b2_file_url = f"{dl_url}/file/{bucket}/{rel_path}"
                for attempt in range(2):
                    try:
                        req = urllib.request.Request(b2_file_url, headers={"Authorization": b2_token})
                        with urllib.request.urlopen(req, timeout=15) as resp:
                            img_bytes = resp.read()
                            ctype = resp.headers.get("Content-Type", "image/png")
                        self.send_response(200)
                        self.send_header("Content-Type", ctype)
                        self.send_header("Content-Length", str(len(img_bytes)))
                        self.send_header("Cache-Control", "public, max-age=31536000, immutable")
                        self.end_headers()
                        self.wfile.write(img_bytes)
                        return
                    except urllib.error.HTTPError as e:
                        if e.code == 401 and attempt == 0:
                            _, dl_url, b2_token = _get_b2_auth(force_refresh=True)
                            continue
                        if e.code == 404:
                            break
                        return self._send_json(502, {"error": f"B2 error {e.code}"})
                    except Exception:
                        break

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

        return super().do_GET() if send_body else super().do_HEAD()

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        data = self._read_json_body()
        if data is None:
            return self._send_json(400, {"error": "Invalid JSON payload"})

        if path == "/api/auth/google":
            credential = (data.get("credential") or "").strip()
            google_client_id = (os.environ.get("GOOGLE_CLIENT_ID") or "").strip()
            if not google_client_id:
                return self._send_json(503, {"error": "Google Sign-In is not configured on the server yet (missing GOOGLE_CLIENT_ID)."})
            if not credential:
                return self._send_json(400, {"error": "Missing Google credential token."})
            try:
                verify_url = f"https://oauth2.googleapis.com/tokeninfo?id_token={quote(credential)}"
                with urllib.request.urlopen(verify_url, timeout=10) as resp:
                    info = json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError:
                return self._send_json(401, {"error": "Invalid or expired Google token."})
            except Exception as e:
                return self._send_json(502, {"error": f"Failed to verify Google token: {e}"})

            if info.get("aud") != google_client_id:
                return self._send_json(401, {"error": "Google token audience mismatch."})
            if str(info.get("email_verified", "")).lower() != "true":
                return self._send_json(401, {"error": "Google account email is not verified."})

            user, err = upsert_google_user(
                email=info.get("email", ""),
                name=info.get("name", ""),
                google_sub=info.get("sub", ""),
                picture=info.get("picture", ""),
            )
            if err:
                return self._send_json(400, {"error": err})
            token = create_session(user["user_id"])
            act = get_user_activity(user["user_id"])
            cookie = f"gate_token={token}; Path=/; SameSite=Lax; Max-Age=2592000"
            return self._send_json(200, {"ok": True, "user": user, "token": token, "activity": act}, [("Set-Cookie", cookie)])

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
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", 8000))
    server = ThreadingHTTPServer((host, port), GateHandler)
    print(f"GATE Simulator running at http://{host}:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
