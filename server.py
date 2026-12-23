#!/usr/bin/env python3
"""Serveur Floria.

- Sert la web app (dossier ./web)
- Comptes utilisateurs (créés en ligne de commande, pas d'inscription depuis l'app)
- Relaie POST /api/identify vers l'API Pl@ntNet (la clé reste côté serveur)
- Enregistre, pour chaque compte, les plantes de l'herbier et leurs photos
- Enregistre les fiches d'entretien, communes à tous les comptes (data/care.json)

Aucune dépendance : bibliothèque standard Python 3.9+.

Lancement :              python3 server.py            (puis http://localhost:8000)
Gestion des comptes :    python3 server.py adduser <nom>
                         python3 server.py passwd <nom>
                         python3 server.py deluser <nom>
                         python3 server.py users

API (toutes les routes sauf /api/status et /api/login demandent d'être connecté) :
    POST   /api/login  /api/logout       GET /api/me
    POST   /api/identify
    GET    /api/plants                    PUT/DELETE /api/plants/<id>
    POST   /api/photos (image brute)      GET /api/photos/<id>
    GET    /api/care                      PUT/DELETE /api/care/<espèce>
"""

import base64
import getpass
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
WEB_DIR = ROOT / "web"
DATA_DIR = ROOT / "data"
CARE_FILE = DATA_DIR / "care.json"
USERS_FILE = DATA_DIR / "users.json"
SESSIONS_FILE = DATA_DIR / "sessions.json"
USERS_DIR = DATA_DIR / "users"

PLANTNET_URL = "https://my-api.plantnet.org/v2/identify/{project}"
ORGANS = {"auto", "leaf", "flower", "fruit", "bark"}
MAX_IMAGES = 5
MAX_BODY = 25 * 1024 * 1024       # identification : 5 photos en base64
MAX_SHEET = 64 * 1024             # une fiche d'entretien
MAX_PLANT = 2 * 1024 * 1024       # une plante (sans les photos)
MAX_PHOTO = 8 * 1024 * 1024       # une photo
SESSION_DAYS = 180
COOKIE = "floria_session"

DATA_LOCK = threading.RLock()     # une écriture à la fois dans data/
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
PHOTO_RE = re.compile(r"^[0-9a-f]{32}$")
USERNAME_RE = re.compile(r"^[A-Za-z0-9._-]{3,32}$")


# ---------- Fichiers JSON ----------
def read_json(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


def write_json(path, data):
    """Écriture atomique : fichier temporaire puis remplacement (jamais de fichier à moitié écrit)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


# ---------- Comptes et sessions ----------
def hash_password(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1, dklen=32).hex()


def load_users():
    return read_json(USERS_FILE, {"users": {}})["users"]


def save_users(users):
    write_json(USERS_FILE, {"version": 1, "users": users})


def check_password(username, password):
    """Renvoie le compte si le mot de passe est bon, sinon None (temps constant)."""
    user = load_users().get(username.lower())
    salt = bytes.fromhex(user["salt"]) if user else b"\0" * 16
    digest = hash_password(password, salt)   # calculé même si le compte n'existe pas
    if user and hmac.compare_digest(digest, user["hash"]):
        return {"key": username.lower(), **user}
    return None


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def new_session(user_key):
    token = secrets.token_urlsafe(32)
    with DATA_LOCK:
        sessions = read_json(SESSIONS_FILE, {"sessions": {}})["sessions"]
        now = time.time()
        sessions = {k: v for k, v in sessions.items() if v["expires"] > now}   # ménage
        sessions[token_hash(token)] = {"user": user_key, "expires": now + SESSION_DAYS * 86400}
        write_json(SESSIONS_FILE, {"sessions": sessions})
    return token


def end_session(token):
    with DATA_LOCK:
        sessions = read_json(SESSIONS_FILE, {"sessions": {}})["sessions"]
        if sessions.pop(token_hash(token), None):
            write_json(SESSIONS_FILE, {"sessions": sessions})


def session_user(token):
    if not token:
        return None
    session = read_json(SESSIONS_FILE, {"sessions": {}})["sessions"].get(token_hash(token))
    if not session or session["expires"] < time.time():
        return None
    user = load_users().get(session["user"])
    return {"key": session["user"], **user} if user else None


# Protection contre les essais de mots de passe en rafale (par adresse IP)
FAILS = {}
FAILS_LOCK = threading.Lock()


def login_blocked(ip):
    with FAILS_LOCK:
        count, until = FAILS.get(ip, (0, 0))
        return until > time.time()


def login_failed(ip):
    with FAILS_LOCK:
        count, until = FAILS.get(ip, (0, 0))
        if until and until <= time.time():
            count = 0   # blocage terminé : le compteur repart de zéro
        count += 1
        FAILS[ip] = (count, time.time() + 60 if count >= 5 else 0)


def login_ok(ip):
    with FAILS_LOCK:
        FAILS.pop(ip, None)


# ---------- Données d'un compte : plantes et photos ----------
def user_dir(user):
    return USERS_DIR / user["id"]


def load_plants(user):
    return read_json(user_dir(user) / "plants.json", {"plants": {}})["plants"]


def save_plants(user, plants):
    write_json(user_dir(user) / "plants.json", {"version": 1, "plants": plants})


def photo_path(user, photo_id):
    return user_dir(user) / "photos" / photo_id


def photo_type(data):
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def photo_ids(plant):
    return {p.get("id") for p in plant.get("photos") or [] if isinstance(p, dict)} - {None}


def remove_photos(user, ids):
    for pid in ids:
        if isinstance(pid, str) and PHOTO_RE.match(pid):
            photo_path(user, pid).unlink(missing_ok=True)


def clean_plant(plant_id, data):
    if not isinstance(data, dict):
        raise ValueError("plante invalide")
    photos = []
    for p in data.get("photos") or []:
        if isinstance(p, dict) and isinstance(p.get("id"), str) and PHOTO_RE.match(p["id"]):
            organ = p.get("organ") if p.get("organ") in ORGANS else "auto"
            photos.append({"id": p["id"], "organ": organ})
    plant = {k: v for k, v in data.items() if k not in {"photos", "blob"}}
    plant.update(id=plant_id, photos=photos[:MAX_IMAGES], updatedAt=int(time.time() * 1000))
    return plant


# ---------- Fiches d'entretien (communes) ----------
def read_sheets():
    return read_json(CARE_FILE, {"sheets": {}}).get("sheets", {})


def write_sheets(sheets):
    write_json(CARE_FILE, {"version": 1, "sheets": sheets})


def clean_sheet(species, data, author):
    """Ne garde que des valeurs simples (texte, nombre, vide) : pas d'objets imbriqués."""
    if not isinstance(data, dict):
        raise ValueError("fiche invalide")
    sheet = {}
    for key, value in list(data.items())[:60]:
        if not isinstance(key, str) or len(key) > 40:
            continue
        if value is None or isinstance(value, (bool, int, float)):
            sheet[key] = value
        elif isinstance(value, str):
            sheet[key] = value[:5000]
    sheet.update(species=species, updatedAt=int(time.time() * 1000), updatedBy=author)
    return sheet


# ---------- Configuration ----------
def load_env(path: Path) -> None:
    """Charge un fichier .env simple (CLE=valeur) sans écraser l'environnement."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


load_env(ROOT / ".env")
API_KEY = os.environ.get("PLANTNET_API_KEY", "").strip()
PROJECT = os.environ.get("PLANTNET_PROJECT", "all").strip() or "all"
MOCK = os.environ.get("PLANTNET_MOCK", "").strip() in {"1", "true", "yes"} or not API_KEY
PORT = int(os.environ.get("PORT", "8000"))


# ---------- Pl@ntNet ----------
def build_multipart(images):
    """Construit un corps multipart/form-data pour Pl@ntNet."""
    boundary = "----floria" + uuid.uuid4().hex
    parts = []
    for i, (data, organ) in enumerate(images):
        parts.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="organs"\r\n\r\n{organ}\r\n'.encode()
        )
        parts.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="images"; filename="photo{i}.jpg"\r\n'
            f"Content-Type: image/jpeg\r\n\r\n".encode()
            + data
            + b"\r\n"
        )
    parts.append(f"--{boundary}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def mock_response():
    """Réponse d'exemple pour tester l'interface sans clé API."""
    def sp(name, author, genus, family, commons, score, gbif):
        return {
            "score": score,
            "species": {
                "scientificNameWithoutAuthor": name,
                "scientificNameAuthorship": author,
                "genus": {"scientificNameWithoutAuthor": genus},
                "family": {"scientificNameWithoutAuthor": family},
                "commonNames": commons,
            },
            "gbif": {"id": gbif},
            "images": [],
        }

    return {
        "mock": True,
        "bestMatch": "Bellis perennis L.",
        "results": [
            sp("Bellis perennis", "L.", "Bellis", "Asteraceae",
               ["Pâquerette", "Petite marguerite"], 0.87, "3117424"),
            sp("Leucanthemum vulgare", "Lam.", "Leucanthemum", "Asteraceae",
               ["Grande marguerite", "Marguerite commune"], 0.06, "3117081"),
            sp("Tripleurospermum inodorum", "(L.) Sch.Bip.", "Tripleurospermum", "Asteraceae",
               ["Matricaire inodore"], 0.03, "3120060"),
        ],
        "remainingIdentificationRequests": 500,
    }


# ---------- Serveur HTTP ----------
class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB_DIR), **kwargs)

    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".webmanifest": "application/manifest+json",
        ".js": "text/javascript",
        ".svg": "image/svg+xml",
    }

    def end_headers(self):
        # Pas de cache (sauf photos, immuables) : on voit toujours la dernière version.
        if not getattr(self, "cacheable", False):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, status, payload, cookie=None):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        if cookie is not None:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(body)

    def read_body(self, limit):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > limit:
            return None
        return self.rfile.read(length)

    @property
    def route(self):
        return self.path.split("?")[0]

    def tail(self, prefix):
        """Partie de l'URL après le préfixe, décodée, ou None."""
        if not self.route.startswith(prefix):
            return None
        return urllib.parse.unquote(self.route[len(prefix):])

    # --- Authentification ---
    def session_token(self):
        auth = self.headers.get("Authorization", "")
        if auth.startswith("Bearer "):          # future app mobile
            return auth[7:].strip()
        cookie = SimpleCookie(self.headers.get("Cookie", ""))
        return cookie[COOKIE].value if COOKIE in cookie else None

    def user(self):
        """Compte connecté, ou envoie 401 et renvoie None."""
        user = session_user(self.session_token())
        if not user:
            self.send_json(401, {"error": "Connexion requise"})
        return user

    def cookie(self, token, max_age):
        return f"{COOKIE}={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={max_age}"

    def mutation_allowed(self):
        """Les requêtes qui modifient doivent venir de l'app (en-tête ajouté par elle)."""
        if self.headers.get("X-Floria") == "1":
            return True
        self.send_json(403, {"error": "Requête refusée"})
        return False

    # --- GET ---
    def do_GET(self):
        r = self.route
        if r == "/api/status":
            return self.send_json(200, {"mock": MOCK, "project": PROJECT})
        if not r.startswith("/api/"):
            return super().do_GET()
        user = self.user()
        if not user:
            return
        if r == "/api/me":
            return self.send_json(200, {"name": user["name"]})
        if r == "/api/care":
            return self.send_json(200, {"sheets": list(read_sheets().values())})
        if r == "/api/plants":
            return self.send_json(200, {"plants": list(load_plants(user).values())})
        pid = self.tail("/api/photos/")
        if pid is not None:
            path = photo_path(user, pid) if PHOTO_RE.match(pid) else None
            if not path or not path.exists():
                return self.send_json(404, {"error": "Photo introuvable"})
            data = path.read_bytes()
            self.cacheable = True
            self.send_response(200)
            self.send_header("Content-Type", photo_type(data) or "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "private, max-age=31536000, immutable")
            self.end_headers()
            self.wfile.write(data)
            return
        return self.send_json(404, {"error": "Route inconnue"})

    # --- POST ---
    def do_POST(self):
        r = self.route
        if not self.mutation_allowed():
            return
        if r == "/api/login":
            return self.login()
        if r == "/api/logout":
            token = self.session_token()
            if token:
                end_session(token)
            return self.send_json(200, {"ok": True}, cookie=self.cookie("", 0))
        user = self.user()
        if not user:
            return
        if r == "/api/photos":
            data = self.read_body(MAX_PHOTO)
            if data is None:
                return self.send_json(413, {"error": "Photo vide ou trop volumineuse (8 Mo max)"})
            if not photo_type(data):
                return self.send_json(400, {"error": "Format d'image non reconnu"})
            pid = uuid.uuid4().hex
            path = photo_path(user, pid)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            return self.send_json(200, {"id": pid})
        if r == "/api/identify":
            return self.identify()
        return self.send_json(404, {"error": "Route inconnue"})

    def login(self):
        ip = self.client_address[0]
        if login_blocked(ip):
            return self.send_json(429, {"error": "Trop d'essais : patientez une minute"})
        try:
            body = json.loads(self.read_body(4096) or b"{}")
            name, password = str(body.get("username", "")).strip(), str(body.get("password", ""))
        except ValueError:
            return self.send_json(400, {"error": "Requête invalide"})
        user = check_password(name, password) if name and password else None
        if not user:
            login_failed(ip)
            time.sleep(0.5)
            return self.send_json(401, {"error": "Nom d'utilisateur ou mot de passe incorrect"})
        login_ok(ip)
        token = new_session(user["key"])
        return self.send_json(200, {"name": user["name"]},
                              cookie=self.cookie(token, SESSION_DAYS * 86400))

    # --- PUT ---
    def do_PUT(self):
        if not self.mutation_allowed():
            return
        user = self.user()
        if not user:
            return
        species = self.tail("/api/care/")
        if species is not None:
            species = " ".join(species.split())
            if not 0 < len(species) <= 200:
                return self.send_json(400, {"error": "Nom d'espèce invalide"})
            body = self.read_body(MAX_SHEET)
            if body is None:
                return self.send_json(413, {"error": "Fiche vide ou trop volumineuse"})
            try:
                sheet = clean_sheet(species, json.loads(body), user["name"])
            except ValueError:
                return self.send_json(400, {"error": "Fiche invalide"})
            with DATA_LOCK:
                sheets = read_sheets()
                sheets[species] = sheet
                write_sheets(sheets)
            return self.send_json(200, sheet)

        plant_id = self.tail("/api/plants/")
        if plant_id is not None:
            if not ID_RE.match(plant_id):
                return self.send_json(400, {"error": "Identifiant invalide"})
            body = self.read_body(MAX_PLANT)
            if body is None:
                return self.send_json(413, {"error": "Plante vide ou trop volumineuse"})
            try:
                plant = clean_plant(plant_id, json.loads(body))
            except ValueError:
                return self.send_json(400, {"error": "Plante invalide"})
            with DATA_LOCK:
                plants = load_plants(user)
                old = plants.get(plant_id)
                plants[plant_id] = plant
                save_plants(user, plants)
                if old:   # photos retirées de la plante : fichiers supprimés
                    remove_photos(user, photo_ids(old) - photo_ids(plant))
            return self.send_json(200, plant)
        return self.send_json(404, {"error": "Route inconnue"})

    # --- DELETE ---
    def do_DELETE(self):
        if not self.mutation_allowed():
            return
        user = self.user()
        if not user:
            return
        species = self.tail("/api/care/")
        if species is not None:
            species = " ".join(species.split())
            with DATA_LOCK:
                sheets = read_sheets()
                existed = sheets.pop(species, None) is not None
                if existed:
                    write_sheets(sheets)
            return self.send_json(200, {"deleted": existed})
        plant_id = self.tail("/api/plants/")
        if plant_id is not None:
            with DATA_LOCK:
                plants = load_plants(user)
                old = plants.pop(plant_id, None)
                if old:
                    save_plants(user, plants)
                    remove_photos(user, photo_ids(old))
            return self.send_json(200, {"deleted": old is not None})
        return self.send_json(404, {"error": "Route inconnue"})

    # --- Identification ---
    def identify(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            return self.send_json(413, {"error": "Requête vide ou trop volumineuse"})
        try:
            payload = json.loads(self.rfile.read(length))
            images = []
            for img in payload.get("images", [])[:MAX_IMAGES]:
                organ = img.get("organ", "auto")
                if organ not in ORGANS:
                    organ = "auto"
                images.append((base64.b64decode(img["data"]), organ))
        except (ValueError, KeyError, TypeError):
            return self.send_json(400, {"error": "Format de requête invalide"})

        if not images:
            return self.send_json(400, {"error": "Aucune photo reçue"})

        if MOCK:
            return self.send_json(200, mock_response())

        lang = payload.get("lang", "fr")
        query = urllib.parse.urlencode({
            "api-key": API_KEY,
            "lang": lang,
            "nb-results": 5,
            "include-related-images": "true",
        })
        body, content_type = build_multipart(images)
        req = urllib.request.Request(
            PLANTNET_URL.format(project=urllib.parse.quote(PROJECT)) + "?" + query,
            data=body,
            headers={"Content-Type": content_type, "Accept": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                return self.send_json(200, json.loads(resp.read()))
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return self.send_json(200, {"results": [], "bestMatch": None})
            try:
                detail = json.loads(e.read()).get("message", "")
            except Exception:
                detail = ""
            messages = {
                401: "Clé API Pl@ntNet invalide",
                413: "Photo trop volumineuse",
                429: "Quota quotidien Pl@ntNet atteint",
            }
            return self.send_json(e.code, {"error": messages.get(e.code, f"Erreur Pl@ntNet {e.code}"),
                                           "detail": detail})
        except (urllib.error.URLError, TimeoutError) as e:
            return self.send_json(502, {"error": "Impossible de joindre Pl@ntNet", "detail": str(e)})


# ---------- Commandes de gestion des comptes ----------
def ask_password():
    while True:
        pw = getpass.getpass("Mot de passe (8 caractères minimum) : ")
        if len(pw) < 8:
            print("Trop court.")
        elif pw != getpass.getpass("Confirmez le mot de passe : "):
            print("Les deux mots de passe sont différents.")
        else:
            return pw


def cmd_adduser(name):
    if not USERNAME_RE.match(name):
        sys.exit("Nom invalide : 3 à 32 caractères, lettres, chiffres, point, tiret ou souligné.")
    with DATA_LOCK:
        if name.lower() in load_users():
            sys.exit(f"Le compte « {name} » existe déjà (pour changer son mot de passe : passwd).")
    password = ask_password()
    salt = secrets.token_bytes(16)
    with DATA_LOCK:
        users = load_users()
        users[name.lower()] = {
            "id": secrets.token_hex(8), "name": name, "salt": salt.hex(),
            "hash": hash_password(password, salt), "createdAt": int(time.time()),
        }
        save_users(users)
    print(f"Compte « {name} » créé.")


def cmd_passwd(name):
    users = load_users()
    if name.lower() not in users:
        sys.exit(f"Compte « {name} » introuvable.")
    password = ask_password()
    salt = secrets.token_bytes(16)
    with DATA_LOCK:
        users = load_users()
        users[name.lower()].update(salt=salt.hex(), hash=hash_password(password, salt))
        save_users(users)
        # Les sessions ouvertes avec l'ancien mot de passe sont fermées
        sessions = read_json(SESSIONS_FILE, {"sessions": {}})["sessions"]
        write_json(SESSIONS_FILE, {"sessions": {k: v for k, v in sessions.items() if v["user"] != name.lower()}})
    print(f"Mot de passe de « {name} » changé ; ses appareils devront se reconnecter.")


def cmd_deluser(name):
    users = load_users()
    user = users.get(name.lower())
    if not user:
        sys.exit(f"Compte « {name} » introuvable.")
    answer = input(f"Supprimer « {user['name']} » ET toutes ses plantes et photos ? Tapez OUI : ")
    if answer.strip() != "OUI":
        sys.exit("Annulé.")
    with DATA_LOCK:
        users.pop(name.lower())
        save_users(users)
        sessions = read_json(SESSIONS_FILE, {"sessions": {}})["sessions"]
        write_json(SESSIONS_FILE, {"sessions": {k: v for k, v in sessions.items() if v["user"] != name.lower()}})
        shutil.rmtree(USERS_DIR / user["id"], ignore_errors=True)
    print(f"Compte « {user['name']} » supprimé.")


def cmd_users():
    users = load_users()
    if not users:
        print("Aucun compte. Créez-en un : python3 server.py adduser <nom>")
    for u in users.values():
        count = len(load_plants(u))
        print(f"- {u['name']}  ({count} plante{'s' if count > 1 else ''}, créé le "
              f"{time.strftime('%d/%m/%Y', time.localtime(u['createdAt']))})")


def main():
    args = sys.argv[1:]
    commands = {"adduser": cmd_adduser, "passwd": cmd_passwd, "deluser": cmd_deluser}
    if args and args[0] in commands and len(args) == 2:
        return commands[args[0]](args[1])
    if args == ["users"]:
        return cmd_users()
    if args:
        sys.exit(__doc__.split("API")[0])

    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    mode = "DÉMO (réponses fictives)" if MOCK else f"Pl@ntNet, flore « {PROJECT} »"
    print(f"Floria sur http://localhost:{PORT}  mode : {mode}")
    if not API_KEY:
        print("  Pas de PLANTNET_API_KEY : ajoute-la dans .env pour de vraies identifications.")
    if not load_users():
        print("  Aucun compte : créez-en un avec  python3 server.py adduser <nom>")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nArrêt.")
        sys.exit(0)


if __name__ == "__main__":
    main()
