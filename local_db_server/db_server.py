#!/usr/bin/env python3
import json
import os
import sqlite3
import subprocess
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.abspath(os.path.join(BASE_DIR, ".."))
DB_PATH = os.path.join(BASE_DIR, "casa_granero.db")
JSON_EXPORT_PATH = os.path.join(PROJECT_ROOT, "data", "catalogo.json")
HOST = "127.0.0.1"
PORT = 8765


def get_conn():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    os.makedirs(os.path.dirname(JSON_EXPORT_PATH), exist_ok=True)
    conn = get_conn()
    cur = conn.cursor()
    cur.execute("""
        CREATE TABLE IF NOT EXISTS products (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            category TEXT NOT NULL,
            weight TEXT NOT NULL,
            price REAL NOT NULL,
            discount INTEGER NOT NULL DEFAULT 0,
            description TEXT NOT NULL,
            image TEXT NOT NULL,
            active INTEGER NOT NULL DEFAULT 1,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS store_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_type TEXT NOT NULL,
            detail TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    """)
    count = cur.execute("SELECT COUNT(*) FROM products").fetchone()[0]
    if count == 0 and os.path.exists(JSON_EXPORT_PATH):
        with open(JSON_EXPORT_PATH, "r", encoding="utf-8") as f:
            items = json.load(f)
        for p in items:
            cur.execute("""
                INSERT OR IGNORE INTO products
                (id, name, category, weight, price, discount, description, image, active)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                p.get("id"),
                p.get("name"),
                p.get("category"),
                p.get("weight"),
                float(p.get("price", 0)),
                int(p.get("discount", 0)),
                p.get("description", ""),
                p.get("image", "assets/logo-casa-granero.png"),
                int(p.get("active", 1))
            ))
    conn.commit()
    conn.close()
    sync_json_from_db()


def list_products(include_inactive=True):
    conn = get_conn()
    if include_inactive:
        rows = conn.execute("SELECT * FROM products ORDER BY updated_at DESC, rowid DESC").fetchall()
    else:
        rows = conn.execute("SELECT * FROM products WHERE active = 1 ORDER BY updated_at DESC, rowid DESC").fetchall()
    conn.close()
    return [dict(r) for r in rows]


def sync_json_from_db():
    active_items = list_products(include_inactive=False)
    with open(JSON_EXPORT_PATH, "w", encoding="utf-8") as f:
        json.dump(active_items, f, ensure_ascii=False, indent=2)
    return len(active_items)


def log_event(event_type, detail):
    conn = get_conn()
    conn.execute("INSERT INTO store_events (event_type, detail) VALUES (?, ?)", (event_type, detail))
    conn.commit()
    conn.close()


class GraneroDBHandler(BaseHTTPRequestHandler):
    def _set_headers(self, status=200, content_type="application/json; charset=utf-8"):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_OPTIONS(self):
        self._set_headers(204)

    def _read_json(self):
        length = int(self.headers.get("Content-Length", 0))
        if length <= 0:
            return {}
        raw = self.rfile.read(length).decode("utf-8")
        return json.loads(raw)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/health":
            self._set_headers(200)
            self.wfile.write(json.dumps({"ok": True, "engine": "sqlite3", "db": DB_PATH}).encode("utf-8"))
            return
        if parsed.path == "/api/products":
            qs = urllib.parse.parse_qs(parsed.query)
            include_inactive = qs.get("all", ["0"])[0] == "1"
            items = list_products(include_inactive=include_inactive)
            self._set_headers(200)
            self.wfile.write(json.dumps(items, ensure_ascii=False).encode("utf-8"))
            return
        self._set_headers(404)
        self.wfile.write(json.dumps({"error": "Ruta no encontrada"}).encode("utf-8"))

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/products":
            data = self._read_json()
            prod_id = data.get("id") or f"cg-{os.urandom(4).hex()}"
            conn = get_conn()
            conn.execute("""
                INSERT INTO products (id, name, category, weight, price, discount, description, image, active, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(id) DO UPDATE SET
                    name=excluded.name,
                    category=excluded.category,
                    weight=excluded.weight,
                    price=excluded.price,
                    discount=excluded.discount,
                    description=excluded.description,
                    image=excluded.image,
                    active=excluded.active,
                    updated_at=CURRENT_TIMESTAMP
            """, (
                prod_id,
                data["name"].strip(),
                data["category"].strip(),
                data["weight"].strip(),
                float(data["price"]),
                int(data.get("discount", 0)),
                data["description"].strip(),
                data.get("image") or "assets/logo-casa-granero.png",
                int(data.get("active", 1))
            ))
            conn.commit()
            conn.close()
            sync_json_from_db()
            log_event("UPSERT_PRODUCT", f"{prod_id}: {data.get('name')}")
            self._set_headers(201)
            self.wfile.write(json.dumps({"ok": True, "id": prod_id}).encode("utf-8"))
            return

        if parsed.path == "/api/events":
            data = self._read_json()
            log_event(data.get("event_type", "QUERY"), json.dumps(data.get("detail", ""), ensure_ascii=False))
            self._set_headers(201)
            self.wfile.write(json.dumps({"ok": True}).encode("utf-8"))
            return

        if parsed.path == "/api/prepare-git":
            git_dir = os.path.join(PROJECT_ROOT, ".git")
            if not os.path.exists(git_dir):
                self._set_headers(200)
                self.wfile.write(json.dumps({
                    "ok": False,
                    "message": "No se detectó repositorio Git en la carpeta del proyecto."
                }, ensure_ascii=False).encode("utf-8"))
                return
            try:
                res = subprocess.run(
                    ["git", "pull", "--rebase", "origin", "main"],
                    cwd=PROJECT_ROOT,
                    capture_output=True,
                    text=True,
                    check=True
                )
                out_msg = (res.stdout or res.stderr or "").strip()
                self._set_headers(200)
                self.wfile.write(json.dumps({
                    "ok": True,
                    "message": f"Preparado con origin/main (git pull --rebase). {out_msg}".strip()
                }, ensure_ascii=False).encode("utf-8"))
            except subprocess.CalledProcessError as exc:
                err_msg = (exc.stderr or exc.stdout or str(exc)).strip()
                self._set_headers(200)
                self.wfile.write(json.dumps({
                    "ok": False,
                    "message": f"No se pudo completar 'git pull --rebase origin main': {err_msg}"
                }, ensure_ascii=False).encode("utf-8"))
            return

        if parsed.path == "/api/sync-github":
            total = sync_json_from_db()
            git_dir = os.path.join(PROJECT_ROOT, ".git")
            if not os.path.exists(git_dir):
                self._set_headers(200)
                self.wfile.write(json.dumps({
                    "ok": True,
                    "exported_products": total,
                    "json_path": JSON_EXPORT_PATH,
                    "git_pushed": False,
                    "message": "BD exportada a data/catalogo.json. Sube data/catalogo.json a tu repositorio de GitHub."
                }, ensure_ascii=False).encode("utf-8"))
                return
            try:
                subprocess.run(["git", "add", "data/catalogo.json"], cwd=PROJECT_ROOT, check=True)
                subprocess.run(["git", "commit", "-m", "Sync catalog from local SQLite DB"], cwd=PROJECT_ROOT, check=False)
                subprocess.run(["git", "push"], cwd=PROJECT_ROOT, check=True)
                self._set_headers(200)
                self.wfile.write(json.dumps({
                    "ok": True,
                    "exported_products": total,
                    "git_pushed": True,
                    "message": "Cambios exportados a data/catalogo.json y enviados (git push) a GitHub."
                }, ensure_ascii=False).encode("utf-8"))
            except Exception as exc:
                self._set_headers(200)
                self.wfile.write(json.dumps({
                    "ok": True,
                    "exported_products": total,
                    "git_pushed": False,
                    "message": f"JSON actualizado en data/catalogo.json, pero git push no se completó: {exc}"
                }, ensure_ascii=False).encode("utf-8"))
            return

        self._set_headers(404)
        self.wfile.write(json.dumps({"error": "Ruta no encontrada"}).encode("utf-8"))

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        parts = parsed.path.strip("/").split("/")
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "products":
            prod_id = urllib.parse.unquote(parts[2])
            conn = get_conn()
            conn.execute("DELETE FROM products WHERE id = ?", (prod_id,))
            conn.commit()
            conn.close()
            sync_json_from_db()
            log_event("DELETE_PRODUCT", prod_id)
            self._set_headers(200)
            self.wfile.write(json.dumps({"ok": True, "deleted": prod_id}).encode("utf-8"))
            return
        self._set_headers(404)
        self.wfile.write(json.dumps({"error": "Ruta no encontrada"}).encode("utf-8"))


if __name__ == "__main__":
    init_db()
    server = ThreadingHTTPServer((HOST, PORT), GraneroDBHandler)
    print(f"Casa Granero Local SQLite API corriendo en http://{HOST}:{PORT}")
    print(f"Archivo SQLite: {DB_PATH}")
    print(f"JSON sincronizado para GitHub: {JSON_EXPORT_PATH}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServidor local detenido.")
        server.server_close()
