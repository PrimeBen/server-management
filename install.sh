#!/usr/bin/env bash
# Installs everything the MX Bikes panel needs on Ubuntu and sets it up as a systemd service.
# Usage (in the panel folder): sudo bash install.sh
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then echo "Bitte mit sudo starten: sudo bash install.sh"; exit 1; fi

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
RUN_USER="${SUDO_USER:-root}"
if [ "$RUN_USER" = "root" ] && [ "${ALLOW_ROOT:-}" != "1" ]; then
  echo "Das Panel und Wine würden als root laufen: jeder Fehler im Panel oder in einem Mod wäre dann ein Fehler im ganzen Server."
  echo "Lege einen normalen Benutzer an (adduser server), melde dich damit an und starte: sudo bash install.sh"
  echo "Wenn du es trotzdem als root willst: sudo ALLOW_ROOT=1 bash install.sh"
  exit 1
fi
# A re-run without PANEL_PORT keeps the port of the existing service instead of resetting it to 8095
OLD_PORT=$(sed -n 's/^Environment=PORT=\([0-9]*\)$/\1/p' /etc/systemd/system/mxb-panel.service 2>/dev/null | head -n 1 || true)
OLD_PORT="${OLD_PORT:-8095}"
PANEL_PORT="${PANEL_PORT:-$OLD_PORT}"
case "$PANEL_PORT" in ''|*[!0-9]*) echo "PANEL_PORT muss eine Zahl sein."; exit 1;; esac
case "${UPLOAD_MBIT:-0}" in *[!0-9]*) echo "UPLOAD_MBIT muss eine ganze Zahl sein (gemessener Upload in Mbit/s)."; exit 1;; esac

# Another program (e.g. AMP on 8080) may already use the port; the panel would then fail to start.
if command -v ss >/dev/null && ss -ltnH "sport = :$PANEL_PORT" | grep -q . && ! { [ "$PANEL_PORT" = "$OLD_PORT" ] && systemctl is-active --quiet mxb-panel; }; then
  echo "Port $PANEL_PORT ist schon belegt. Anderen Port wählen, z. B.: sudo PANEL_PORT=8096 bash install.sh"
  exit 1
fi

echo "== Pakete installieren (Wine, Xvfb, Entpacker, git) =="
dpkg --add-architecture i386
apt-get update
# "wine" brings /usr/bin/wine and wineserver; wine64 alone only has /usr/lib/wine/wine64. util-linux has taskset.
DEBIAN_FRONTEND=noninteractive apt-get install -y curl ca-certificates git xvfb xauth libarchive-tools util-linux wine wine64
# 32-bit Wine is only needed for a 32-bit mxbikes.exe; some Ubuntu versions name it differently.
DEBIAN_FRONTEND=noninteractive apt-get install -y wine32:i386 || DEBIAN_FRONTEND=noninteractive apt-get install -y wine32 || echo "Hinweis: wine32 nicht installiert (nur für 32-Bit-Programme nötig)."

echo "== Java für Minecraft =="
# Minecraft 26.x needs Java 25, older versions Java 21. Not every Ubuntu has both packages.
DEBIAN_FRONTEND=noninteractive apt-get install -y openjdk-25-jre-headless || echo "Hinweis: Java 25 nicht verfügbar (Ubuntu zu alt?). Minecraft 26.x braucht es."
DEBIAN_FRONTEND=noninteractive apt-get install -y openjdk-21-jre-headless || true

echo "== Node.js prüfen =="
NODE_MAJOR=$(node -v 2>/dev/null | sed 's/v\([0-9]*\).*/\1/' || echo 0)
if [ "${NODE_MAJOR:-0}" -lt 20 ] || ! command -v npm >/dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

echo "== Panel-Abhängigkeiten installieren =="
chown -R "$RUN_USER": "$APP_DIR"
# data/ holds the password hash, the Discord webhook and playit's key: only the panel's user may read it
mkdir -p "$APP_DIR/data" && chown "$RUN_USER": "$APP_DIR/data" && chmod 700 "$APP_DIR/data"
sudo -u "$RUN_USER" bash -c 'cd "$1" && npm install --omit=dev --no-save --no-fund --no-audit' _ "$APP_DIR"

if ! grep -q '"passwordHash": "[^"]' "$APP_DIR/data/panel.json" 2>/dev/null; then
  echo "== Passwort für das Panel festlegen =="
  while true; do
    read -rsp "Passwort (mind. 8 Zeichen): " PW || { echo; echo "Kein Terminal zum Eingeben. Melde dich normal am Server an und starte dort: cd '$APP_DIR' && sudo -u $RUN_USER node server/index.js --set-password (fragt nach dem Passwort)"; exit 1; }; echo
    read -rsp "Nochmal: " PW2; echo
    [ "$PW" = "$PW2" ] && [ ${#PW} -ge 8 ] && break
    echo "Passwörter stimmen nicht überein oder sind zu kurz."
  done
  # through the environment, not as a sudo argument: sudo writes its command line into the system log
  PANEL_PASSWORD="$PW" runuser -u "$RUN_USER" -- bash -c 'cd "$1" && node server/index.js --set-password' _ "$APP_DIR"
fi

if command -v ufw >/dev/null && LANGUAGE= LC_ALL=C ufw status | grep -q "Status: active"; then
  echo "== Firewall-Ports öffnen =="
  # The panel speaks plain http: open it only for home networks, not for the whole internet.
  for NET in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16; do
    ufw allow from "$NET" to any port "$PANEL_PORT" proto tcp
  done
  ufw allow 54210/udp            # MX Bikes default port; for another port the panel shows the ufw command
  ufw allow 54210/tcp            # protocol isn't documented; UDP is the usual one, TCP opened to be safe
  ufw allow 25565/tcp            # Minecraft
  ufw allow 9600                 # Assetto Corsa (UDP + TCP)
  ufw allow 8081/tcp             # Assetto Corsa HTTP
  ufw allow 30814                # BeamMP (UDP + TCP)
fi

echo "== Dienst einrichten =="
# Lower ping under load: the panel and the game servers (children inherit it) get a higher CPU priority. Off by default: sudo GAME_PRIORITY=1 bash install.sh
# Undo: install again without it. Needs the service to start as root (systemd sets the priority before it switches to $RUN_USER).
NICE_LINE=""
[ "${GAME_PRIORITY:-0}" = "1" ] && NICE_LINE="Nice=-5"
cat > /etc/systemd/system/mxb-panel.service <<EOF
[Unit]
Description=Server Management (MX Bikes, Minecraft, Assetto Corsa, BeamMP)
After=network-online.target
Wants=network-online.target

[Service]
User=$RUN_USER
WorkingDirectory=${APP_DIR//%/%%}
Environment=PORT=$PANEL_PORT
ExecStart=$(command -v node) server/index.js
Restart=on-failure
# Game servers run in the panel's cgroup: stopping the panel stops them too (SIGTERM to all, so Minecraft
# saves the world), and none are left behind holding their ports. 90 s gives big worlds time to save.
KillMode=control-group
TimeoutStopSec=90
# Hardening that does not touch Wine, Java or AssettoServer: no new privileges (setuid, sudo) for the panel and
# its children, /usr and /etc read-only. PrivateTmp and ProtectHome are left out on purpose (Wine and Xvfb use /tmp and
# the panel folder may be under /home).
NoNewPrivileges=true
ProtectSystem=full
# Many sockets/files for Minecraft and AssettoServer; Wine's esync needs a high open-file limit too.
LimitNOFILE=65536
$NICE_LINE

[Install]
WantedBy=multi-user.target
EOF
# Network settings for game traffic (UDP/TCP buffers, BBR where the kernel has it). Skip: sudo TUNE_NETWORK=0 bash install.sh
# Undo: sudo rm /etc/sysctl.d/99-server-management.conf && sudo reboot (sysctl --system does not reset removed values)
SYSCTL_FILE=/etc/sysctl.d/99-server-management.conf
if [ "${TUNE_NETWORK:-1}" = "0" ]; then
  echo "== Netzwerk-Tuning übersprungen (TUNE_NETWORK=0) =="
else
  echo "== Netzwerk für Spieleverkehr einstellen =="
  {
    echo "# Server Management: written by install.sh. Remove this file and reboot to undo."
    echo "net.core.rmem_max=4194304"
    echo "net.core.wmem_max=4194304"
    echo "net.core.rmem_default=1048576"
    echo "net.core.wmem_default=1048576"
    echo "net.core.netdev_max_backlog=4096"
    echo "net.ipv4.tcp_slow_start_after_idle=0"
    echo "net.ipv4.tcp_fastopen=3"
    if grep -qw bbr /proc/sys/net/ipv4/tcp_available_congestion_control 2>/dev/null; then
      echo "net.core.default_qdisc=fq"
      echo "net.ipv4.tcp_congestion_control=bbr"
    fi
  } > "$SYSCTL_FILE"
  sysctl --system >/dev/null 2>&1 || echo "Hinweis: sysctl konnte die Werte nicht laden (Container?). Das Panel läuft trotzdem."
  echo "Gespeichert in $SYSCTL_FILE. Rückgängig: sudo rm $SYSCTL_FILE && sudo reboot"
fi

# Upload shared out so that mod downloads don't slow down the players: sudo UPLOAD_MBIT=<measured upload> bash install.sh
# Off by default. A run without the variable leaves it as it is, UPLOAD_MBIT=0 removes it.
SHAPER=/usr/local/sbin/mxb-upload-shaper
SHAPER_UNIT=/etc/systemd/system/mxb-upload-shaper.service
if [ "${UPLOAD_MBIT:-}" = "0" ]; then
  systemctl disable --now mxb-upload-shaper 2>/dev/null || true
  rm -f "$SHAPER" "$SHAPER_UNIT"
elif [ -n "${UPLOAD_MBIT:-}" ]; then
  echo "== Upload aufteilen ($UPLOAD_MBIT Mbit/s) =="
  install -m 755 -o root -g root "$APP_DIR/scripts/upload-shaper.sh" "$SHAPER"
  cat > "$SHAPER_UNIT" <<EOF
[Unit]
Description=Server Management: game traffic before downloads
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$SHAPER start $UPLOAD_MBIT
ExecStop=$SHAPER stop

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable mxb-upload-shaper
  systemctl restart mxb-upload-shaper || echo "Hinweis: Die Aufteilung ließ sich nicht einschalten, das Netz läuft normal weiter. Grund: journalctl -u mxb-upload-shaper"
  echo "Ausschalten: sudo UPLOAD_MBIT=0 bash install.sh"
fi

systemctl daemon-reload
systemctl enable mxb-panel
systemctl restart mxb-panel

IP=$(hostname -I 2>/dev/null | awk '{print $1}' || true)
IP="${IP:-<Server-IP>}"
echo
echo "Fertig. Panel öffnen: http://$IP:$PANEL_PORT und unter Einrichtung auf \"Alles einrichten\" drücken."
echo "Status ansehen: systemctl status mxb-panel   Logs: journalctl -u mxb-panel -f"
if command -v ufw >/dev/null && LANGUAGE= LC_ALL=C ufw status | grep -q "Status: active"; then
  echo
  echo "Die Firewall lässt das Panel (Port $PANEL_PORT) nur aus dem Heimnetz zu."
  echo "Über Tailscale freigeben: sudo ufw allow in on tailscale0 to any port $PANEL_PORT proto tcp"
  echo "Von überall freigeben (Passwort geht dann unverschlüsselt übers Internet): sudo ufw allow $PANEL_PORT/tcp"
  if LANGUAGE= LC_ALL=C ufw status | grep -Eq "^$PANEL_PORT/tcp +ALLOW +Anywhere"; then
    echo "Hinweis: Eine ältere Regel gibt Port $PANEL_PORT schon für alle frei. Entfernen mit: sudo ufw delete allow $PANEL_PORT/tcp"
  fi
fi
