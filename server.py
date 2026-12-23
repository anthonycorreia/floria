#!/usr/bin/env python3
"""Serveur de développement Floria.

- Sert la web app (dossier ./web)
- Relaie POST /api/identify vers l'API Pl@ntNet (la clé reste côté serveur)
- Enregistre les fiches d'entretien dans data/care.json :
    GET    /api/care             toutes les fiches
    PUT    /api/care/<espèce>    crée ou remplace une fiche
    DELETE /api/care/<espèce>    supprime une fiche

Aucune dépendance : bibliothèque standard Python 3.9+.
Lancement :  python3 server.py   (puis http://localhost:8000)
"""

import base64
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
WEB_DIR = ROOT / "web"
PLANTNET_URL = "https://my-api.plantnet.org/v2/identify/{project}"
ORGANS = {"auto", "leaf", "flower", "fruit", "bark"}
MAX_IMAGES = 5
MAX_BODY = 25 * 1024 * 1024  # 25 Mo
DATA_DIR = ROOT / "data"
CARE_FILE = DATA_DIR / "care.json"
CARE_LOCK = threading.Lock()
MAX_SHEET = 64 * 1024  # 64 Ko par fiche, largement assez pour du texte


# ---------- Fiches d'entretien (fichier JSON) ----------
def read_sheets():
    """Fiches enregistrées, indexées par nom scientifique."""
    try:
        return json.loads(CARE_FILE.read_text(encoding="utf-8")).get("sheets", {})
    except FileNotFoundError:
        return {}


def write_sheets(sheets):
    """Écriture atomique : fichier temporaire puis remplacement (pas de fichier à moitié écrit)."""
    DATA_DIR.mkdir(exist_ok=True)
    tmp = CARE_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps({"version": 1, "sheets": sheets}, ensure_ascii=False, indent=2),
                   encoding="utf-8")
    os.replace(tmp, CARE_FILE)


def clean_sheet(species, data):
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
    sheet["species"] = species
    sheet["updatedAt"] = int(time.time() * 1000)
    return sheet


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
        # Pas de cache en dev, pour voir les modifications immédiatement.
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_body(self, limit):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > limit:
            return None
        return self.rfile.read(length)

    def care_species(self):
        """Nom d'espèce dans /api/care/<espèce>, ou None."""
        path = self.path.split("?")[0]
        if not path.startswith("/api/care/"):
            return None
        species = " ".join(urllib.parse.unquote(path[len("/api/care/"):]).split())
        return species if 0 < len(species) <= 200 else None

    def do_GET(self):
        if self.path == "/api/status":
            return self.send_json(200, {"mock": MOCK, "project": PROJECT})
        if self.path.split("?")[0] == "/api/care":
            with CARE_LOCK:
                return self.send_json(200, {"sheets": list(read_sheets().values())})
        return super().do_GET()

    def do_PUT(self):
        species = self.care_species()
        if not species:
            return self.send_json(404, {"error": "Route inconnue"})
        body = self.read_body(MAX_SHEET)
        if body is None:
            return self.send_json(413, {"error": "Fiche vide ou trop volumineuse"})
        try:
            sheet = clean_sheet(species, json.loads(body))
        except ValueError:
            return self.send_json(400, {"error": "Fiche invalide"})
        with CARE_LOCK:
            sheets = read_sheets()
            sheets[species] = sheet
            write_sheets(sheets)
        return self.send_json(200, sheet)

    def do_DELETE(self):
        species = self.care_species()
        if not species:
            return self.send_json(404, {"error": "Route inconnue"})
        with CARE_LOCK:
            sheets = read_sheets()
            existed = sheets.pop(species, None) is not None
            if existed:
                write_sheets(sheets)
        return self.send_json(200, {"deleted": existed})

    def do_POST(self):
        if self.path.split("?")[0] != "/api/identify":
            return self.send_json(404, {"error": "Route inconnue"})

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


def main():
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    mode = "DÉMO (réponses fictives)" if MOCK else f"Pl@ntNet, flore « {PROJECT} »"
    print(f"Floria sur http://localhost:{PORT}  mode : {mode}")
    if not API_KEY:
        print("  Pas de PLANTNET_API_KEY : ajoute-la dans .env pour de vraies identifications.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nArrêt.")
        sys.exit(0)


if __name__ == "__main__":
    main()
