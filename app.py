#!/usr/bin/env python3
"""Panneau de contrôle du serveur : tableau de bord, fichiers, services, système."""
import codecs
import fcntl
import ipaddress
import json
import os
import pty
import pwd
import re
import sqlite3
import signal
import struct
import termios
import platform
import shutil
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request
from functools import wraps
from pathlib import Path
import secrets

import psutil
from flask import (Flask, abort, jsonify, redirect, render_template, request,
                   send_file, session, url_for)
from werkzeug.security import check_password_hash

BASE = Path(__file__).resolve().parent
DATA = Path(os.environ.get("PANEL_DATA", BASE / "data"))
CONFIG = json.loads((DATA / "config.json").read_text())
ROOT = Path(CONFIG["files_root"]).resolve()
SHARES_FILE = DATA / "shares.json"
HELPER = os.environ.get("PANEL_HELPER", "/usr/local/sbin/panel-helper")
SUDO = [] if os.environ.get("PANEL_NO_SUDO") else ["sudo", "-n"]
UPDATE_LOG = Path("/var/log/panel-update.log")
SERVICES = {"ssh": "Accès SSH", "xrdp": "Bureau à distance", "tailscaled": "Tailscale"}
PORT = int(CONFIG.get("port", 8080))
GUEST_ROOT = (ROOT / CONFIG.get("guest_folder", "Classe")).resolve()
GUEST_MAX = int(CONFIG.get("guest_max_mb", 2048)) * 1024 * 1024

ROOT.mkdir(parents=True, exist_ok=True)
if CONFIG.get("guest_password_hash"):
    GUEST_ROOT.mkdir(parents=True, exist_ok=True)

app = Flask(__name__, template_folder=str(BASE / "templates"),
            static_folder=str(BASE / "static"))
app.secret_key = CONFIG["secret_key"]
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    PERMANENT_SESSION_LIFETIME=60 * 60 * 24 * 30,
    MAX_CONTENT_LENGTH=None,
)

# ---------------------------------------------------------------- sécurité
FAILS = {}
FAILS_LOCK = threading.Lock()


def locked_out(ip):
    with FAILS_LOCK:
        n, t = FAILS.get(ip, (0, 0))
        if time.time() - t > 300:
            FAILS.pop(ip, None)
            return False
        return n >= 5


def register_fail(ip):
    with FAILS_LOCK:
        n, t = FAILS.get(ip, (0, 0))
        FAILS[ip] = (n + 1, time.time())


def client_ip():
    # Derrière Tailscale Funnel, la requête arrive de 127.0.0.1 : on prend alors l'IP transmise.
    ip = request.remote_addr or ""
    if ip in ("127.0.0.1", "::1"):
        fwd = request.headers.get("X-Forwarded-For", "").split(",")[0].strip()
        if fwd:
            return fwd
    return ip


def role():
    return session.get("role", "admin")


def is_admin():
    return role() == "admin"


def login_required(f):
    @wraps(f)
    def wrapper(*args, **kwargs):
        if not session.get("ok"):
            if request.path.startswith("/api/"):
                return jsonify(error="Session expirée"), 401
            return redirect(url_for("login"))
        # Toute action qui modifie quelque chose doit venir de l'app elle-même
        if request.method != "GET" and request.headers.get("X-Panel") != "1":
            abort(403)
        return f(*args, **kwargs)
    return wrapper


def admin_required(f):
    @wraps(f)
    @login_required
    def wrapper(*args, **kwargs):
        if not is_admin():
            return jsonify(error="Réservé à l'administrateur"), 403
        return f(*args, **kwargs)
    return wrapper


def helper(*args, wait=True):
    cmd = [*SUDO, HELPER, *args]
    if not wait:
        subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return 0, ""
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    return r.returncode, (r.stdout + r.stderr).strip()


# ---------------------------------------------------------------- fichiers
def user_root():
    return ROOT if is_admin() else GUEST_ROOT


def resolve(rel, root=None):
    root = root or user_root()
    rel = (rel or "").replace("\\", "/").strip("/")
    p = (root / rel).resolve()
    if p != root and root not in p.parents:
        abort(400, "Chemin interdit")
    return p


def clean_name(name):
    name = (name or "").replace("\\", "/").split("/")[-1].replace("\x00", "").strip()
    if name in ("", ".", ".."):
        abort(400, "Nom invalide")
    return name[:255]


def unique_path(folder, name):
    target = folder / name
    if not target.exists():
        return target
    stem, ext = os.path.splitext(name)
    i = 1
    while (folder / f"{stem} ({i}){ext}").exists():
        i += 1
    return folder / f"{stem} ({i}){ext}"


SHARES_LOCK = threading.Lock()


def load_shares():
    try:
        return json.loads(SHARES_FILE.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def save_shares(shares):
    tmp = SHARES_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(shares, indent=2, ensure_ascii=False))
    tmp.replace(SHARES_FILE)


# ---------------------------------------------------------------- pages
@app.route("/login", methods=["GET", "POST"])
def login():
    error = None
    if request.method == "POST":
        ip = client_ip()
        pw = request.form.get("password", "")
        who = None
        if locked_out(ip):
            error = "Trop d'essais. Réessaie dans 5 minutes."
        elif check_password_hash(CONFIG["password_hash"], pw):
            who = "admin"
        elif CONFIG.get("guest_password_hash") and check_password_hash(CONFIG["guest_password_hash"], pw):
            who = "guest"
        if who:
            session.clear()
            session["ok"] = True
            session["role"] = who
            session.permanent = True
            with FAILS_LOCK:
                FAILS.pop(ip, None)
            return redirect(url_for("index"))
        if not error:
            register_fail(ip)
            time.sleep(1)
            error = "Mot de passe incorrect."
    return render_template("login.html", error=error, host=socket.gethostname())


@app.route("/logout")
def logout():
    session.clear()
    return redirect(url_for("login"))


@app.route("/")
@login_required
def index():
    guest = not is_admin()
    return render_template("index.html", host=socket.gethostname(), role=role(),
                           user="invité" if guest else CONFIG.get("user", "serveur"),
                           root_label="~/" + (GUEST_ROOT.name if guest else ROOT.name))


@app.route("/manifest.json")
def manifest():
    return jsonify({
        "name": "Serveur", "short_name": "Serveur", "start_url": "/",
        "display": "standalone", "background_color": "#07090d", "theme_color": "#07090d",
        "icons": [{"src": "/static/icon-512.png", "sizes": "512x512", "type": "image/png"},
                  {"src": "/static/icon-192.png", "sizes": "192x192", "type": "image/png"}],
    })


# ---------------------------------------------------------------- tableau de bord
psutil.cpu_percent(interval=None)

# ---- historique : échantillonnage dans SQLite, pour les graphiques multi-jours
HISTORY_DB = DATA / "history.db"
HISTORY_KEEP_DAYS = 8
HISTORY_EVERY = 60  # secondes entre deux mesures


def _history_db():
    db = sqlite3.connect(HISTORY_DB, timeout=10)
    db.execute("CREATE TABLE IF NOT EXISTS samples (ts INTEGER PRIMARY KEY, "
               "cpu REAL, ram REAL, disk REAL, temp REAL, recv INTEGER, sent INTEGER)")
    return db


def _history_sampler():
    while True:
        try:
            vm = psutil.virtual_memory()
            du = shutil.disk_usage("/")
            net = psutil.net_io_counters()
            db = _history_db()
            db.execute("INSERT OR REPLACE INTO samples VALUES (?,?,?,?,?,?,?)",
                       (int(time.time()), psutil.cpu_percent(interval=None), vm.percent,
                        round(du.used / du.total * 100, 1), temperature(), net.bytes_recv, net.bytes_sent))
            db.execute("DELETE FROM samples WHERE ts < ?", (int(time.time()) - HISTORY_KEEP_DAYS * 86400,))
            db.commit()
            db.close()
        except Exception:
            pass
        time.sleep(HISTORY_EVERY)


@app.route("/api/history")
@admin_required
def history():
    ranges = {"24h": 86400, "7d": 7 * 86400}
    span = ranges.get(request.args.get("range", "24h"), 86400)
    since = int(time.time()) - span
    buckets = 120
    width = max(HISTORY_EVERY, span // buckets)
    try:
        db = _history_db()
        rows = db.execute("SELECT ts, cpu, ram, disk, temp, recv, sent FROM samples "
                          "WHERE ts >= ? ORDER BY ts", (since,)).fetchall()
        db.close()
    except Exception:
        rows = []
    # moyenne par intervalle de temps (downsampling), + débit réseau depuis les compteurs
    out = []
    prev = None
    for ts, cpu, ram, disk, temp, recv, sent in rows:
        rate_in = rate_out = 0
        if prev:
            dt = ts - prev[0]
            if 0 < dt <= HISTORY_EVERY * 3:
                rate_in = max(0, (recv - prev[1]) / dt)
                rate_out = max(0, (sent - prev[2]) / dt)
        prev = (ts, recv, sent)
        out.append((ts, cpu, ram, disk, temp, rate_in, rate_out))
    series = {}
    for ts, cpu, ram, disk, temp, ri, ro in out:
        b = ts - (ts % width)
        s = series.setdefault(b, {"cpu": [], "ram": [], "disk": [], "temp": [], "ri": [], "ro": []})
        s["cpu"].append(cpu); s["ram"].append(ram); s["disk"].append(disk)
        if temp is not None:
            s["temp"].append(temp)
        s["ri"].append(ri); s["ro"].append(ro)
    avg = lambda xs: round(sum(xs) / len(xs), 1) if xs else None
    points = [{"t": b, "cpu": avg(v["cpu"]), "ram": avg(v["ram"]), "disk": avg(v["disk"]),
               "temp": avg(v["temp"]), "net_in": avg(v["ri"]), "net_out": avg(v["ro"])}
              for b, v in sorted(series.items())]
    return jsonify(points=points, span=span, count=len(rows))


def temperature():
    try:
        temps = psutil.sensors_temperatures()
    except (AttributeError, OSError):
        return None
    best = None
    for entries in temps.values():
        for e in entries:
            if e.current and (best is None or e.current > best):
                best = e.current
    return round(best, 1) if best else None


def ip_addresses():
    out = []
    for name, addrs in psutil.net_if_addrs().items():
        for a in addrs:
            if a.family == socket.AF_INET and not a.address.startswith("127."):
                out.append({"iface": name, "ip": a.address})
    return out


@app.route("/api/stats")
@admin_required
def stats():
    vm = psutil.virtual_memory()
    du_root = shutil.disk_usage("/")
    net = psutil.net_io_counters()
    procs = []
    for p in psutil.process_iter(["pid", "name", "cpu_percent", "memory_percent", "username"]):
        info = p.info
        if info["name"] in ("kthreadd",) or info["cpu_percent"] is None:
            continue
        procs.append(info)
    procs.sort(key=lambda x: x["cpu_percent"] or 0, reverse=True)
    try:
        load = os.getloadavg()
    except OSError:
        load = (0, 0, 0)
    return jsonify(
        cpu=psutil.cpu_percent(interval=None),
        cores=psutil.cpu_percent(interval=None, percpu=True),
        ram={"used": vm.total - vm.available, "total": vm.total, "percent": vm.percent},
        disk={"used": du_root.used, "total": du_root.total,
              "percent": round(du_root.used / du_root.total * 100, 1)},
        temp=temperature(),
        uptime=int(time.time() - psutil.boot_time()),
        load=[round(x, 2) for x in load],
        net={"sent": net.bytes_sent, "recv": net.bytes_recv, "t": time.time()},
        host=socket.gethostname(),
        kernel=platform.release(),
        ips=ip_addresses(),
        procs=[{"pid": p["pid"], "name": p["name"], "cpu": round(p["cpu_percent"] or 0, 1),
                "mem": round(p["memory_percent"] or 0, 1)} for p in procs[:6]],
        reboot_required=Path("/var/run/reboot-required").exists(),
    )


# ---------------------------------------------------------------- services
@app.route("/api/services")
@admin_required
def services():
    out = []
    for name, label in SERVICES.items():
        r = subprocess.run(["systemctl", "is-active", name], capture_output=True, text=True)
        out.append({"name": name, "label": label, "state": r.stdout.strip() or "inconnu"})
    return jsonify(services=out)


@app.route("/api/services/<name>/restart", methods=["POST"])
@admin_required
def restart_service(name):
    if name not in SERVICES:
        abort(400)
    code, out = helper("restart", name)
    if code != 0:
        return jsonify(error=out or "Échec du redémarrage"), 500
    return jsonify(ok=True)


# ---------------------------------------------------------------- système
@app.route("/api/power/<action>", methods=["POST"])
@admin_required
def power(action):
    if action not in ("reboot", "poweroff"):
        abort(400)
    threading.Timer(1.5, lambda: helper(action, wait=False)).start()
    return jsonify(ok=True)


def update_running():
    r = subprocess.run(["systemctl", "is-active", "panel-update"], capture_output=True, text=True)
    return r.stdout.strip() in ("active", "activating")


@app.route("/api/update", methods=["GET", "POST"])
@admin_required
def update():
    if request.method == "POST":
        if update_running():
            return jsonify(error="Une mise à jour est déjà en cours"), 409
        code, out = helper("update")
        if code != 0:
            return jsonify(error=out or "Impossible de lancer la mise à jour"), 500
        time.sleep(0.5)
    try:
        lines = UPDATE_LOG.read_text(errors="replace").splitlines()
    except FileNotFoundError:
        lines = []
    done = None
    for line in lines[-3:]:
        if line.startswith("__DONE__"):
            done = int(line.split()[1])
    return jsonify(running=update_running(), done=done,
                   log=[l for l in lines if not l.startswith("__DONE__")][-200:])


# ---------------------------------------------------------------- labo pentest
LABS = {
    "dvwa": {
        "name": "DVWA", "port": 8081,
        "desc": "Damn Vulnerable Web Application : un site rempli de failles classiques, "
                "avec 4 niveaux de difficulté.",
        "topics": ["Injection SQL", "XSS", "Injection de commandes", "Upload", "CSRF", "Force brute"],
        "tips": ["Identifiants : admin / password",
                 "Au premier lancement, clique sur « Create / Reset Database » puis reconnecte-toi",
                 "Change la difficulté dans « DVWA Security » (low → impossible)"],
    },
    "juice": {
        "name": "OWASP Juice Shop", "port": 8082,
        "desc": "Une fausse boutique en ligne moderne avec plus de 100 défis classés par étoiles.",
        "topics": ["OWASP Top 10", "API", "Authentification", "Logique métier", "JWT"],
        "tips": ["Premier défi : trouver la page cachée du tableau des scores",
                 "Ouvre les outils de développement du navigateur (F12) et lis le code",
                 "Burp Suite est ton meilleur ami ici"],
    },
}


@app.route("/api/lab")
@admin_required
def lab():
    code, out = helper("lab-status")
    if code == 4 or out.strip() == "nodocker":
        return jsonify(docker=False, labs=[])
    if code != 0:
        return jsonify(error=out or "Impossible de lire l'état du labo"), 500
    states = {}
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 2 and parts[0] in LABS:
            started = int(parts[2]) if len(parts) > 2 and parts[2].isdigit() else 0
            hours = int(parts[3]) if len(parts) > 3 and parts[3].isdigit() else 4
            left = max(0, hours * 3600 - int(time.time() - started)) if started and parts[1] == "running" else None
            states[parts[0]] = {"state": parts[1], "left": left}
    ips = ip_addresses()
    lan = next((i["ip"] for i in ips if not i["iface"].startswith("tailscale") and not i["iface"].startswith("docker")
                and not i["iface"].startswith("br-") and not i["iface"].startswith("veth")), None)
    ts = next((i["ip"] for i in ips if i["iface"].startswith("tailscale")), None)
    labs = [dict(id=k, **v, **states.get(k, {"state": "stopped", "left": None})) for k, v in LABS.items()]
    return jsonify(docker=True, labs=labs, lan=lan, ts=ts)


@app.route("/api/lab/<name>/<action>", methods=["POST"])
@admin_required
def lab_action(name, action):
    if name not in LABS or action not in ("start", "stop"):
        abort(400)
    code, out = helper("lab-" + action, name)
    if code != 0:
        return jsonify(error=out or "Action impossible"), 500
    return jsonify(ok=True)


# ---------------------------------------------------------------- terminal web
TS_NET = ipaddress.ip_network("100.64.0.0/10")
TERM_UNLOCK_SECONDS = 2 * 3600
TERM_IDLE_SECONDS = 15 * 60
TERM_MAX = 3
TERMS = {}
TERMS_LOCK = threading.Lock()


def local_request():
    """Vrai seulement pour le réseau local ou Tailscale. Jamais via Funnel (Internet)."""
    if request.headers.get("Tailscale-Funnel-Request"):
        return False
    try:
        ip = ipaddress.ip_address(client_ip())
    except ValueError:
        return False
    if ip.is_loopback:  # relais Funnel sans adresse transmise : on refuse par prudence
        return False
    return ip.is_private or ip in TS_NET


def term_unlocked():
    return session.get("term_until", 0) > time.time()


class Term:
    def __init__(self):
        pw = pwd.getpwuid(os.getuid())
        shell = pw.pw_shell if pw.pw_shell and os.path.exists(pw.pw_shell) else "/bin/bash"
        env = {
            "TERM": "xterm-256color", "COLORTERM": "truecolor",
            "HOME": pw.pw_dir, "USER": pw.pw_name, "LOGNAME": pw.pw_name, "SHELL": shell,
            "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            "LANG": os.environ.get("LANG", "C.UTF-8"),
        }
        pid, fd = pty.fork()
        if pid == 0:  # processus enfant : on devient le shell de l'utilisateur
            try:
                os.chdir(pw.pw_dir)
                os.execve(shell, ["-" + os.path.basename(shell)], env)
            finally:
                os._exit(1)
        self.pid, self.fd = pid, fd
        self.id = secrets.token_urlsafe(8)
        self.created = self.seen = time.time()
        self.buf, self.start, self.alive = "", 0, True
        self.cond = threading.Condition()
        self.dec = codecs.getincrementaldecoder("utf-8")("replace")
        self.resize(100, 30)
        threading.Thread(target=self._reader, daemon=True).start()

    def _reader(self):
        while True:
            try:
                data = os.read(self.fd, 65536)
            except OSError:
                data = b""
            if not data:
                break
            text = self.dec.decode(data)
            with self.cond:
                self.buf += text
                if len(self.buf) > 400_000:  # on garde la fin de l'historique
                    cut = len(self.buf) - 300_000
                    self.buf, self.start = self.buf[cut:], self.start + cut
                self.cond.notify_all()
        with self.cond:
            self.alive = False
            self.cond.notify_all()
        try:
            os.waitpid(self.pid, 0)
        except ChildProcessError:
            pass
        try:
            os.close(self.fd)
        except OSError:
            pass

    def read(self, pos, timeout=20):
        self.seen = time.time()
        with self.cond:
            if pos >= self.start + len(self.buf) and self.alive:
                self.cond.wait(timeout)
            pos = min(max(pos, self.start), self.start + len(self.buf))
            return self.buf[pos - self.start:], self.start + len(self.buf), self.alive

    def write(self, data):
        self.seen = time.time()
        raw = data.encode()
        while raw:
            n = os.write(self.fd, raw)
            raw = raw[n:]

    def resize(self, cols, rows):
        cols, rows = max(20, min(int(cols), 400)), max(5, min(int(rows), 200))
        try:
            fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
        except OSError:
            pass

    def kill(self):
        for sig in (signal.SIGHUP, signal.SIGKILL):
            if not self.alive:
                return
            try:
                os.killpg(self.pid, sig)
            except (ProcessLookupError, PermissionError):
                return
            time.sleep(1.5)


def _reap_terms():
    while True:
        time.sleep(60)
        with TERMS_LOCK:
            items = list(TERMS.items())
        for tid, t in items:
            if not t.alive or time.time() - t.seen > TERM_IDLE_SECONDS:
                t.kill()
                with TERMS_LOCK:
                    TERMS.pop(tid, None)


threading.Thread(target=_reap_terms, daemon=True).start()
threading.Thread(target=_history_sampler, daemon=True).start()


def term_required(f):
    @wraps(f)
    @admin_required
    def wrapper(*args, **kwargs):
        if not local_request():
            return jsonify(error="Terminal disponible seulement chez toi ou via Tailscale"), 403
        if not term_unlocked():
            return jsonify(error="Terminal verrouillé", locked=True), 403
        return f(*args, **kwargs)
    return wrapper


def get_term(tid):
    with TERMS_LOCK:
        t = TERMS.get(tid)
    if not t:
        abort(404, "Session terminée")
    return t


@app.route("/api/term/status")
@admin_required
def term_status():
    with TERMS_LOCK:
        alive = [t.id for t in TERMS.values() if t.alive]
    ips = ip_addresses()
    lan = next((i["ip"] for i in ips if i["iface"].startswith(("eth", "en", "wl"))), None)
    ts = next((i["ip"] for i in ips if i["iface"].startswith("tailscale")), None)
    return jsonify(allowed=local_request(), unlocked=term_unlocked(), sessions=alive, lan=lan, ts=ts)


@app.route("/api/term/unlock", methods=["POST"])
@admin_required
def term_unlock():
    if not local_request():
        return jsonify(error="Terminal disponible seulement chez toi ou via Tailscale"), 403
    ip = client_ip()
    if locked_out(ip):
        return jsonify(error="Trop d'essais. Réessaie dans 5 minutes."), 429
    if not check_password_hash(CONFIG["password_hash"], (request.get_json(force=True) or {}).get("password", "")):
        register_fail(ip)
        time.sleep(1)
        return jsonify(error="Mot de passe incorrect"), 403
    session["term_until"] = time.time() + TERM_UNLOCK_SECONDS
    return jsonify(ok=True)


@app.route("/api/term/lock", methods=["POST"])
@admin_required
def term_lock():
    session.pop("term_until", None)
    return jsonify(ok=True)


@app.route("/api/term/new", methods=["POST"])
@term_required
def term_new():
    with TERMS_LOCK:
        for tid in [k for k, v in TERMS.items() if not v.alive]:
            TERMS.pop(tid)
        if len(TERMS) >= TERM_MAX:
            return jsonify(error=f"{TERM_MAX} sessions maximum : ferme-en une"), 409
    t = Term()
    with TERMS_LOCK:
        TERMS[t.id] = t
    return jsonify(id=t.id)


@app.route("/api/term/<tid>/read")
@term_required
def term_read(tid):
    data, pos, alive = get_term(tid).read(int(request.args.get("pos", 0)))
    return jsonify(data=data, pos=pos, alive=alive)


@app.route("/api/term/<tid>/write", methods=["POST"])
@term_required
def term_write(tid):
    t = get_term(tid)
    if not t.alive:
        return jsonify(error="Session terminée"), 410
    t.write(str((request.get_json(force=True) or {}).get("data", ""))[:65536])
    return jsonify(ok=True)


@app.route("/api/term/<tid>/resize", methods=["POST"])
@term_required
def term_resize(tid):
    d = request.get_json(force=True) or {}
    get_term(tid).resize(d.get("cols", 100), d.get("rows", 30))
    return jsonify(ok=True)


@app.route("/api/term/<tid>/close", methods=["POST"])
@term_required
def term_close(tid):
    t = get_term(tid)
    threading.Thread(target=t.kill, daemon=True).start()
    with TERMS_LOCK:
        TERMS.pop(tid, None)
    return jsonify(ok=True)


# ---------------------------------------------------------------- sécurité
PIHOLE_URL = CONFIG.get("pihole_url", "").rstrip("/")
PIHOLE_PW = CONFIG.get("pihole_password", "")
_pi_sid = {"sid": None, "lock": threading.Lock()}


def _pi_call(method, path, sid=None, body=None):
    url = PIHOLE_URL + path
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if sid:
        req.add_header("X-FTL-SID", sid)
    with urllib.request.urlopen(req, timeout=6) as r:
        raw = r.read()
    return json.loads(raw) if raw else {}


def _pi_login():
    r = _pi_call("POST", "/api/auth", body={"password": PIHOLE_PW})
    sid = (r.get("session") or {}).get("sid")
    _pi_sid["sid"] = sid
    return sid


def pihole_get(path):
    """Appel GET authentifié, avec reconnexion si la session a expiré."""
    with _pi_sid["lock"]:
        sid = _pi_sid["sid"] or _pi_login()
        try:
            return _pi_call("GET", path, sid=sid)
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                sid = _pi_login()
                return _pi_call("GET", path, sid=sid)
            raise


def pihole_stats():
    if not (PIHOLE_URL and PIHOLE_PW):
        return {"configured": False}
    try:
        s = pihole_get("/api/stats/summary")
        q = s.get("queries", {})
        top = pihole_get("/api/stats/top_domains?blocked=true&count=5").get("domains", [])
        return {
            "configured": True, "ok": True,
            "total": q.get("total", 0), "blocked": q.get("blocked", 0),
            "percent": round(q.get("percent_blocked", 0), 1),
            "domains_blocked": (s.get("gravity", {}) or {}).get("domains_being_blocked", 0),
            "clients": (s.get("clients", {}) or {}).get("active", 0),
            "top_blocked": [{"domain": d.get("domain", "?"), "count": d.get("count", 0)} for d in top],
        }
    except Exception as e:
        return {"configured": True, "ok": False, "error": str(e)[:120]}


def parse_sec(out):
    fw, f2b, jails, bans, ports, logins = "inconnu", "absent", [], [], [], []
    for line in out.splitlines():
        p = line.split()
        if not p:
            continue
        tag = p[0]
        if tag == "FW":
            fw = " ".join(p[1:])
        elif tag == "F2B":
            f2b = p[1]
        elif tag == "JAIL" and len(p) >= 4:
            jails.append({"name": p[1], "banned": int(p[2]) if p[2].isdigit() else 0,
                          "total": int(p[3]) if p[3].isdigit() else 0})
        elif tag == "BAN" and len(p) >= 3:
            bans.append({"jail": p[1], "ip": p[2]})
        elif tag == "PORT" and len(p) >= 4:
            ports.append({"proto": p[1], "port": p[2], "prog": p[3]})
        elif tag == "SSH" and len(p) >= 4:
            logins.append({"result": p[1], "user": p[2], "ip": p[3], "when": " ".join(p[4:])})
    logins.reverse()
    return {"firewall": fw, "fail2ban": f2b, "jails": jails, "bans": bans,
            "ports": ports, "logins": logins}


@app.route("/api/security")
@admin_required
def security():
    code, out = helper("sec")
    data = parse_sec(out if code == 0 else "")
    data["pihole"] = pihole_stats()
    return jsonify(data)


@app.route("/api/security/unban", methods=["POST"])
@admin_required
def security_unban():
    d = request.get_json(force=True) or {}
    jail, ip = str(d.get("jail", "")), str(d.get("ip", ""))
    code, out = helper("fail2ban-unban", jail, ip)
    if code != 0:
        return jsonify(error=out or "Débannissement impossible"), 500
    return jsonify(ok=True)


@app.route("/api/security/pihole/<action>", methods=["POST"])
@admin_required
def security_pihole(action):
    if action not in ("start", "stop"):
        abort(400)
    code, out = helper("pihole-" + action)
    if code != 0:
        return jsonify(error=out.strip() or "Action impossible"), 500
    return jsonify(ok=True)


# ---------------------------------------------------------------- sauvegardes
BACKUP_DIR = Path(os.environ.get("PANEL_BACKUP_DIR", "/opt/panel/backups"))
BACKUP_RE = re.compile(r"^sauvegarde-[0-9]{8}-[0-9]{4}\.tar\.gz$")


def list_backups():
    out = []
    try:
        for e in BACKUP_DIR.iterdir():
            if BACKUP_RE.match(e.name):
                st = e.stat()
                out.append({"name": e.name, "size": st.st_size, "mtime": int(st.st_mtime)})
    except OSError:
        pass
    out.sort(key=lambda x: x["mtime"], reverse=True)
    return out


@app.route("/api/backup")
@admin_required
def backup():
    return jsonify(backups=list_backups())


@app.route("/api/backup/run", methods=["POST"])
@admin_required
def backup_run():
    code, out = helper("backup-now")
    if code != 0:
        return jsonify(error=out.strip() or "Sauvegarde impossible"), 500
    return jsonify(ok=True)


@app.route("/api/backup/download")
@admin_required
def backup_download():
    name = request.args.get("name", "")
    if not BACKUP_RE.match(name):
        abort(400)
    f = BACKUP_DIR / name
    if not f.is_file():
        abort(404)
    return send_file(f, as_attachment=True, download_name=name)


# ---------------------------------------------------------------- mise à jour du panneau (CI/CD)
REPO_DIR = CONFIG.get("repo_dir", "")
REPO_URL = "https://github.com/jesuiscob/Serveur-maison"


def _git(*args, check_network=False):
    try:
        r = subprocess.run(["git", "-C", REPO_DIR, *args], capture_output=True, text=True, timeout=25)
        return r.stdout.strip() if r.returncode == 0 else None
    except Exception:
        return None


@app.route("/api/panel/version")
@admin_required
def panel_version():
    if not REPO_DIR or not Path(REPO_DIR, ".git").exists():
        return jsonify(available=False)
    current = _git("rev-parse", "--short", "HEAD")
    subject = _git("log", "-1", "--format=%s")
    _git("fetch", "--quiet")
    behind = _git("rev-list", "--count", "HEAD..@{u}")
    try:
        behind = int(behind)
    except (TypeError, ValueError):
        behind = 0
    return jsonify(available=True, current=current, subject=subject, behind=behind, url=REPO_URL)


@app.route("/api/panel/update", methods=["POST"])
@admin_required
def panel_update():
    code, out = helper("selfupdate")
    if code != 0:
        return jsonify(error=out.strip() or "Mise à jour impossible"), 500
    restarting = "->" in out
    return jsonify(ok=True, message=out.strip(), restarting=restarting)


# ---------------------------------------------------------------- fichiers (API)
@app.route("/api/files")
@login_required
def list_files():
    folder = resolve(request.args.get("path"))
    if not folder.is_dir():
        abort(404)
    root = user_root()
    by_path = {v["path"]: k for k, v in load_shares().items()} if is_admin() else {}
    items = []
    for entry in folder.iterdir():
        try:
            st = entry.stat()
        except OSError:
            continue
        rel = str(entry.relative_to(root))
        items.append({
            "name": entry.name, "dir": entry.is_dir(), "size": st.st_size if entry.is_file() else None,
            "mtime": int(st.st_mtime), "path": rel, "share": by_path.get(rel),
        })
    items.sort(key=lambda x: (not x["dir"], x["name"].lower()))
    rel = "" if folder == root else str(folder.relative_to(root))
    usage = shutil.disk_usage(ROOT)
    return jsonify(path=rel, items=items, free=usage.free, total=usage.total)


@app.route("/api/files/upload", methods=["POST"])
@login_required
def upload():
    if not is_admin() and (request.content_length or 0) > GUEST_MAX:
        return jsonify(error=f"Trop lourd : {GUEST_MAX // 1024 // 1024} Mo maximum par envoi"), 413
    folder = resolve(request.form.get("path"))
    if not folder.is_dir():
        abort(404)
    saved = []
    for f in request.files.getlist("files"):
        target = unique_path(folder, clean_name(f.filename))
        f.save(target)
        saved.append(target.name)
    return jsonify(ok=True, saved=saved)


@app.route("/api/files/mkdir", methods=["POST"])
@login_required
def mkdir():
    data = request.get_json(force=True)
    folder = resolve(data.get("path"))
    target = folder / clean_name(data.get("name"))
    if target.exists():
        return jsonify(error="Ce nom existe déjà"), 409
    target.mkdir()
    return jsonify(ok=True)


@app.route("/api/files/rename", methods=["POST"])
@admin_required
def rename():
    data = request.get_json(force=True)
    src = resolve(data.get("path"))
    if src == ROOT:
        abort(400)
    dst = src.parent / clean_name(data.get("name"))
    if dst.exists():
        return jsonify(error="Ce nom existe déjà"), 409
    old_rel = str(src.relative_to(ROOT))
    src.rename(dst)
    new_rel = str(dst.relative_to(ROOT))
    with SHARES_LOCK:
        shares = load_shares()
        for v in shares.values():
            if v["path"] == old_rel:
                v["path"] = new_rel
            elif v["path"].startswith(old_rel + "/"):
                v["path"] = new_rel + v["path"][len(old_rel):]
        save_shares(shares)
    return jsonify(ok=True)


@app.route("/api/files/delete", methods=["POST"])
@admin_required
def delete():
    data = request.get_json(force=True)
    target = resolve(data.get("path"))
    if target == ROOT:
        abort(400)
    rel = str(target.relative_to(ROOT))
    if target.is_dir() and not target.is_symlink():
        shutil.rmtree(target)
    else:
        target.unlink()
    with SHARES_LOCK:
        shares = load_shares()
        shares = {k: v for k, v in shares.items()
                  if v["path"] != rel and not v["path"].startswith(rel + "/")}
        save_shares(shares)
    return jsonify(ok=True)


@app.route("/api/files/download")
@login_required
def download():
    target = resolve(request.args.get("path"))
    if not target.is_file():
        abort(404)
    inline = request.args.get("inline") == "1"
    return send_file(target, as_attachment=not inline, download_name=target.name)


@app.route("/api/files/share", methods=["POST"])
@admin_required
def share():
    data = request.get_json(force=True)
    target = resolve(data.get("path"))
    if not target.is_file():
        return jsonify(error="Seuls les fichiers peuvent être partagés"), 400
    rel = str(target.relative_to(ROOT))
    with SHARES_LOCK:
        shares = load_shares()
        for k, v in shares.items():
            if v["path"] == rel:
                return jsonify(token=k)
        token = secrets.token_urlsafe(9)
        shares[token] = {"path": rel, "created": int(time.time()), "downloads": 0}
        save_shares(shares)
    return jsonify(token=token)


@app.route("/api/files/unshare", methods=["POST"])
@admin_required
def unshare():
    token = request.get_json(force=True).get("token")
    with SHARES_LOCK:
        shares = load_shares()
        shares.pop(token, None)
        save_shares(shares)
    return jsonify(ok=True)


@app.route("/api/shares")
@admin_required
def list_shares():
    shares = load_shares()
    out = []
    for k, v in shares.items():
        p = ROOT / v["path"]
        out.append({"token": k, "path": v["path"], "name": p.name, "exists": p.is_file(),
                    "size": p.stat().st_size if p.is_file() else None,
                    "created": v["created"], "downloads": v.get("downloads", 0)})
    out.sort(key=lambda x: x["created"], reverse=True)
    return jsonify(shares=out)


# ---------------------------------------------------------------- liens publics
def shared_file(token):
    v = load_shares().get(token)
    if not v:
        abort(404)
    p = resolve(v["path"], ROOT)
    if not p.is_file():
        abort(404)
    return p


@app.route("/s/<token>")
def public_share(token):
    p = shared_file(token)
    return render_template("share.html", name=p.name, size=p.stat().st_size, token=token,
                           host=socket.gethostname())


@app.route("/s/<token>/dl")
def public_download(token):
    p = shared_file(token)
    with SHARES_LOCK:
        shares = load_shares()
        if token in shares:
            shares[token]["downloads"] = shares[token].get("downloads", 0) + 1
            save_shares(shares)
    return send_file(p, as_attachment=True, download_name=p.name)


@app.errorhandler(400)
@app.errorhandler(403)
@app.errorhandler(404)
@app.errorhandler(410)
@app.errorhandler(413)
def api_error(e):
    if request.path.startswith("/api/"):
        return jsonify(error=getattr(e, "description", "Erreur")), e.code
    return e


if __name__ == "__main__":
    try:
        from waitress import serve
        print(f"Panneau disponible sur le port {PORT}")
        serve(app, host="0.0.0.0", port=PORT, threads=16,
              max_request_body_size=64 * 1024 ** 3, channel_timeout=600,
              # Tailscale Funnel relaie depuis 127.0.0.1 : on lui fait confiance pour l'IP du visiteur
              trusted_proxy="127.0.0.1", trusted_proxy_count=1,
              trusted_proxy_headers={"x-forwarded-for"}, clear_untrusted_proxy_headers=True)
    except ImportError:
        app.run(host="0.0.0.0", port=PORT, threaded=True)
