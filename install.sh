#!/bin/bash
# Installation (ou mise à jour) du panneau de contrôle.
# Usage : sudo bash install.sh
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Lance ce script avec sudo : sudo bash install.sh"; exit 1
fi

SRC="$(cd "$(dirname "$0")" && pwd)"
USER_NAME="${SUDO_USER:-serveur}"
HOME_DIR="$(getent passwd "$USER_NAME" | cut -d: -f6)"
DEST=/opt/panel
DATA=$DEST/data
FILES_ROOT="$HOME_DIR/Partage"
PORT=8080

echo "==> Installation des dépendances"
apt-get update -qq
apt-get install -y -qq python3-flask python3-psutil python3-waitress git >/dev/null

echo "==> Copie de l'application dans $DEST"
mkdir -p "$DEST" "$DATA"
cp "$SRC/app.py" "$DEST/"
rm -rf "$DEST/templates" "$DEST/static"
cp -r "$SRC/templates" "$SRC/static" "$DEST/"
chown -R root:root "$DEST"
chmod -R u=rwX,go=rX "$DEST"
chown "$USER_NAME": "$DATA"
chmod 700 "$DATA"

echo "==> Dossier partagé : $FILES_ROOT"
mkdir -p "$FILES_ROOT"
chown "$USER_NAME": "$FILES_ROOT"

ask_pw() {  # ask_pw "question" -> met le résultat dans $PW (vide autorisé si $2 = vide-ok)
  while true; do
    read -rsp "$1" P1; echo
    if [ -z "$P1" ] && [ "${2:-}" = "vide-ok" ]; then PW=""; return; fi
    if [ -z "$P1" ]; then echo "  Le mot de passe ne peut pas être vide."; continue; fi
    read -rsp "  Retape-le : " P2; echo
    if [ "$P1" != "$P2" ]; then echo "  Les deux mots de passe ne correspondent pas."; continue; fi
    PW="$P1"; return
  done
}

ADMIN_PW=""
if [ -f "$DATA/config.json" ]; then
  read -rp "Changer le mot de passe ADMIN du panneau ? [o/N] " r
  if [[ "$r" =~ ^[oOyY] ]]; then ask_pw "Nouveau mot de passe admin : "; ADMIN_PW="$PW"; fi
else
  ask_pw "Choisis le mot de passe ADMIN du panneau : "; ADMIN_PW="$PW"
fi

GUEST_ACTION=keep; GUEST_PW=""
echo
echo "Accès invité : un 2e mot de passe qui donne accès UNIQUEMENT au dossier $FILES_ROOT/Classe"
echo "(envoyer et télécharger des fichiers, sans pouvoir supprimer ni voir le reste)."
read -rp "Configurer l'accès invité ? [o/N] " r
if [[ "$r" =~ ^[oOyY] ]]; then
  ask_pw "Mot de passe invité (laisse vide pour DÉSACTIVER l'accès invité) : " vide-ok
  if [ -z "$PW" ]; then GUEST_ACTION=off; else GUEST_ACTION=set; GUEST_PW="$PW"; fi
fi

ADMIN_PW="$ADMIN_PW" GUEST_PW="$GUEST_PW" GUEST_ACTION="$GUEST_ACTION" USER_NAME="$USER_NAME" \
FILES_ROOT="$FILES_ROOT" PORT="$PORT" DATA="$DATA" python3 - <<'PY2'
import json, os, secrets
from werkzeug.security import generate_password_hash, check_password_hash
path = os.path.join(os.environ["DATA"], "config.json")
try:
    cfg = json.load(open(path))
except (FileNotFoundError, json.JSONDecodeError):
    cfg = {}
cfg.setdefault("secret_key", secrets.token_hex(32))
cfg.setdefault("guest_folder", "Classe")
cfg.setdefault("guest_max_mb", 2048)
cfg.update(files_root=os.environ["FILES_ROOT"], user=os.environ["USER_NAME"], port=int(os.environ["PORT"]))
changed = False
if os.environ["ADMIN_PW"]:
    cfg["password_hash"] = generate_password_hash(os.environ["ADMIN_PW"]); changed = True
action = os.environ["GUEST_ACTION"]
if action == "set":
    if check_password_hash(cfg["password_hash"], os.environ["GUEST_PW"]):
        print("  ✗ Le mot de passe invité doit être différent du mot de passe admin. Accès invité inchangé.")
    else:
        cfg["guest_password_hash"] = generate_password_hash(os.environ["GUEST_PW"]); changed = True
        print("  ✓ Accès invité activé.")
elif action == "off":
    cfg.pop("guest_password_hash", None); changed = True
    print("  ✓ Accès invité désactivé.")
if changed:
    cfg["secret_key"] = secrets.token_hex(32)  # déconnecte toutes les sessions ouvertes
with open(path, "w") as f:
    json.dump(cfg, f, indent=2)
os.chmod(path, 0o600)
PY2
unset P1 P2 PW ADMIN_PW GUEST_PW
chown "$USER_NAME": "$DATA/config.json"
mkdir -p "$FILES_ROOT/Classe"
chown "$USER_NAME": "$FILES_ROOT/Classe"
[ -f "$DATA/shares.json" ] || { echo '{}' > "$DATA/shares.json"; chown "$USER_NAME": "$DATA/shares.json"; }

echo "==> Droits pour les boutons (redémarrer, éteindre, mises à jour, services)"
install -o root -g root -m 755 "$SRC/panel-helper" /usr/local/sbin/panel-helper
echo "$USER_NAME ALL=(root) NOPASSWD: /usr/local/sbin/panel-helper" > /tmp/panel.sudoers
visudo -cf /tmp/panel.sudoers >/dev/null
install -o root -g root -m 440 /tmp/panel.sudoers /etc/sudoers.d/panel
rm -f /tmp/panel.sudoers
touch /var/log/panel-update.log
chmod 644 /var/log/panel-update.log

echo
if command -v docker >/dev/null 2>&1; then
  echo "==> Labo pentest : Docker est déjà installé."
  INSTALL_LAB=""
  read -rp "Pré-télécharger les machines du labo maintenant ? [o/N] " r
  [[ "$r" =~ ^[oOyY] ]] && INSTALL_LAB=pull
else
  echo "Labo pentest : installe Docker pour lancer des sites volontairement vulnérables"
  echo "(DVWA, OWASP Juice Shop) depuis l'onglet « Labo ». Environ 1,5 Go d'espace disque."
  read -rp "Installer le labo pentest ? [o/N] " r
  INSTALL_LAB=""
  [[ "$r" =~ ^[oOyY] ]] && INSTALL_LAB=install
fi
if [ "$INSTALL_LAB" = install ]; then
  echo "==> Installation de Docker"
  apt-get install -y -qq docker.io >/dev/null
  systemctl enable --now docker >/dev/null 2>&1
fi
if [ -n "$INSTALL_LAB" ]; then
  echo "==> Téléchargement des machines du labo (quelques minutes)"
  docker pull vulnerables/web-dvwa || echo "  ! DVWA sera téléchargé au premier démarrage"
  docker pull bkimminich/juice-shop || echo "  ! Juice Shop sera téléchargé au premier démarrage"
fi
touch /var/log/panel-lab.log
chmod 644 /var/log/panel-lab.log

echo
echo "Pare-feu : n'autorise que les services utiles (SSH, panneau, bureau, DNS, Tailscale)"
echo "et bloque tout le reste. Tailscale et SSH restent toujours accessibles."
read -rp "Activer le pare-feu (ufw) ? [O/n] " r
if [[ ! "$r" =~ ^[nN] ]]; then
  echo "==> Configuration du pare-feu"
  apt-get install -y -qq ufw >/dev/null
  # On autorise AVANT d'activer, pour ne jamais se couper l'accès.
  ufw --force reset >/dev/null 2>&1 || true
  ufw default deny incoming >/dev/null
  ufw default allow outgoing >/dev/null
  ufw allow in on tailscale0 >/dev/null 2>&1 || true   # VPN + Funnel (panneau public)
  ufw allow 22/tcp    >/dev/null   # SSH
  ufw allow 8080/tcp  >/dev/null   # panneau
  ufw allow 3389/tcp  >/dev/null   # bureau à distance
  ufw allow 53        >/dev/null   # DNS (Pi-hole)
  ufw allow 8053/tcp  >/dev/null   # interface Pi-hole
  ufw allow 8081/tcp  >/dev/null   # labo DVWA
  ufw allow 8082/tcp  >/dev/null   # labo Juice Shop
  ufw --force enable  >/dev/null
  echo "  ✓ Pare-feu actif (SSH, panneau, bureau, DNS, labo, Tailscale autorisés)."
fi

echo
read -rp "Installer Fail2ban (bannit les IP qui forcent SSH) ? [O/n] " r
if [[ ! "$r" =~ ^[nN] ]]; then
  echo "==> Installation de Fail2ban"
  apt-get install -y -qq fail2ban >/dev/null
  if [ ! -f /etc/fail2ban/jail.d/panel-sshd.conf ]; then
    cat > /etc/fail2ban/jail.d/panel-sshd.conf <<'JAIL'
[sshd]
enabled  = true
backend  = systemd
maxretry = 4
findtime = 10m
bantime  = 1h
JAIL
  fi
  systemctl enable --now fail2ban >/dev/null 2>&1
  systemctl restart fail2ban 2>/dev/null || true
fi

echo
echo "Pi-hole : bloqueur de publicités pour TOUT le réseau (via Docker)."
echo "Il écoute le DNS sur le port 53 ; ton panneau affichera ses statistiques."
PIHOLE_DONE=""
if command -v docker >/dev/null 2>&1; then
  read -rp "Installer Pi-hole ? [o/N] " r
  if [[ "$r" =~ ^[oOyY] ]]; then
    if [ -n "$(docker ps -aq --filter name=^pihole$)" ]; then
      echo "  Pi-hole est déjà présent, on le garde."
      PIHOLE_DONE=keep
    else
      PIHOLE_PW=$(python3 -c "import secrets,string; print(''.join(secrets.choice(string.ascii_letters+string.digits) for _ in range(16)))")
      mkdir -p /opt/panel/data/pihole/etc /opt/panel/data/pihole/dnsmasq
      echo "==> Téléchargement et démarrage de Pi-hole (quelques minutes)"
      if docker run -d --name pihole --restart unless-stopped \
          -p 53:53/tcp -p 53:53/udp -p 8053:80/tcp \
          -e TZ=Europe/Paris \
          -e FTLCONF_webserver_api_password="$PIHOLE_PW" \
          -e FTLCONF_dns_listeningMode=all \
          -v /opt/panel/data/pihole/etc:/etc/pihole \
          --dns 127.0.0.1 --dns 1.1.1.1 \
          pihole/pihole:latest >/dev/null; then
        PIHOLE_DONE=new
      else
        echo "  ! Échec. Le port 53 est peut-être déjà pris (systemd-resolved)."
        echo "    Voir : sudo ss -ulnp | grep :53"
      fi
    fi
  fi
else
  echo "  (Docker n'est pas installé : relance ce script et accepte le labo pour l'ajouter.)"
fi

# Enregistre la config Pi-hole pour le panneau (URL + mot de passe)
if [ "$PIHOLE_DONE" = new ]; then
  PIHOLE_PW="$PIHOLE_PW" DATA="$DATA" python3 - <<'PY2'
import json, os
path = os.path.join(os.environ["DATA"], "config.json")
cfg = json.load(open(path))
cfg["pihole_url"] = "http://127.0.0.1:8053"
cfg["pihole_password"] = os.environ["PIHOLE_PW"]
json.dump(cfg, open(path, "w"), indent=2)
os.chmod(path, 0o600)
PY2
  chown "$USER_NAME": "$DATA/config.json"
  echo "  ✓ Pi-hole installé. Interface : http://<ip-du-serveur>:8053/admin"
fi

echo "==> Sauvegarde automatique chaque nuit"
mkdir -p /opt/panel/backups
chown "$USER_NAME": /opt/panel/backups
cat > /etc/systemd/system/panel-backup.service <<'UNIT'
[Unit]
Description=Sauvegarde du serveur maison
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/panel-helper backup-run
UNIT
cat > /etc/systemd/system/panel-backup.timer <<'UNIT'
[Unit]
Description=Sauvegarde nocturne du serveur maison
[Timer]
OnCalendar=*-*-* 03:30:00
Persistent=true
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now panel-backup.timer >/dev/null 2>&1

# Enregistre le chemin du dépôt Git pour la mise à jour depuis le panneau
if [ -d "$SRC/.git" ]; then
  SRC_DIR="$SRC" DATA="$DATA" python3 - <<'PY2'
import json, os
path = os.path.join(os.environ["DATA"], "config.json")
cfg = json.load(open(path))
cfg["repo_dir"] = os.environ["SRC_DIR"]
json.dump(cfg, open(path, "w"), indent=2)
os.chmod(path, 0o600)
PY2
  chown "$USER_NAME": "$DATA/config.json"
  # git doit accepter ce dépôt quel que soit le propriétaire (root l'appelle via runuser)
  runuser -u "$USER_NAME" -- git config --global --add safe.directory "$SRC" 2>/dev/null || true

  echo
  read -rp "Mettre à jour le panneau automatiquement chaque nuit depuis GitHub ? [o/N] " r
  if [[ "$r" =~ ^[oOyY] ]]; then
    cat > /etc/systemd/system/panel-selfupdate.service <<'UNIT'
[Unit]
Description=Mise a jour du panneau depuis GitHub
After=network-online.target
Wants=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/panel-helper selfupdate
UNIT
    cat > /etc/systemd/system/panel-selfupdate.timer <<'UNIT'
[Unit]
Description=Mise a jour nocturne du panneau
[Timer]
OnCalendar=*-*-* 04:15:00
Persistent=true
[Install]
WantedBy=timers.target
UNIT
    systemctl daemon-reload
    systemctl enable --now panel-selfupdate.timer >/dev/null 2>&1
    echo "  ✓ Mise à jour automatique activée (chaque nuit à 4h15)."
  else
    systemctl disable --now panel-selfupdate.timer >/dev/null 2>&1 || true
  fi
fi

echo "==> Service au démarrage"
sed "s/__USER__/$USER_NAME/" "$SRC/panel.service" > /etc/systemd/system/panel.service
systemctl daemon-reload
systemctl enable panel >/dev/null 2>&1
systemctl restart panel
sleep 2

if systemctl is-active --quiet panel; then
  LAN_IP=$(ip -4 -o addr show scope global 2>/dev/null | grep -v tailscale | awk 'NR==1{print $4}' | cut -d/ -f1 || true)
  TS_IP=$(tailscale ip -4 2>/dev/null | head -n1 || true)
  echo
  echo "  ✓ Panneau installé et lancé."
  echo "    Chez toi      : http://$LAN_IP:$PORT"
  [ -n "$TS_IP" ] && echo "    De partout    : http://$TS_IP:$PORT  (Tailscale activé sur l'appareil)"
  echo "    Fichiers      : $FILES_ROOT"
  echo
else
  echo "  ✗ Le panneau ne démarre pas. Voici les dernières lignes du journal :"
  journalctl -u panel -n 30 --no-pager
  exit 1
fi
