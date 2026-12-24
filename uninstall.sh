#!/usr/bin/env bash
# Removes the mxb-panel service. Asks before touching firewall rules and network settings. Never deletes data/ or the panel folder.
# Usage: sudo bash uninstall.sh
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then echo "Bitte mit sudo starten: sudo bash uninstall.sh"; exit 1; fi

UNIT=/etc/systemd/system/mxb-panel.service
PANEL_PORT=$(sed -n 's/^Environment=PORT=\([0-9]*\)$/\1/p' "$UNIT" 2>/dev/null | head -n 1 || true)
PANEL_PORT="${PANEL_PORT:-8095}"

ask() { local a; read -rp "$1 [j/N] " a || a=n; [ "$a" = "j" ] || [ "$a" = "J" ]; }

echo "== Dienst entfernen =="
systemctl disable --now mxb-panel 2>/dev/null || echo "Der Dienst war nicht eingerichtet oder läuft nicht."
rm -f "$UNIT"
rm -rf /etc/systemd/system/mxb-panel.service.d
systemctl daemon-reload
echo "Dienst entfernt. Laufende Spielserver wurden mit dem Panel beendet."

systemctl disable --now mxb-upload-shaper 2>/dev/null || true
rm -f /usr/local/sbin/mxb-upload-shaper /etc/systemd/system/mxb-upload-shaper.service
systemctl daemon-reload

SYSCTL_FILE=/etc/sysctl.d/99-server-management.conf
if [ -f "$SYSCTL_FILE" ] && ask "Netzwerk-Einstellungen ($SYSCTL_FILE) entfernen?"; then
  rm -f "$SYSCTL_FILE"
  sysctl --system >/dev/null 2>&1 || true
  echo "Entfernt. Die alten Werte gelten erst wieder nach einem Neustart des Rechners (sudo reboot)."
fi

if command -v ufw >/dev/null && LANGUAGE= LC_ALL=C ufw status | grep -q "Status: active" \
   && ask "Firewall-Regeln von install.sh entfernen (Panel-Port $PANEL_PORT, 54210, 25565, 9600, 8081, 30814)? Spielserver anderer Programme auf diesen Ports verlieren dann ihre Freigabe."; then
  for NET in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16; do
    ufw delete allow from "$NET" to any port "$PANEL_PORT" proto tcp || true
  done
  for R in 54210/udp 54210/tcp 25565/tcp 9600 8081/tcp 30814; do ufw delete allow "$R" || true; done
fi

echo
echo "Fertig. Der Panel-Ordner und data/ (Spiele, Welten, Passwort) bleiben unberührt."
echo "Wine, Java und Node.js bleiben installiert. Zum Löschen den Panel-Ordner von Hand entfernen, vorher data/ sichern."
