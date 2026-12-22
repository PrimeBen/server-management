#!/usr/bin/env bash
# Keeps mod downloads from slowing down the players who are driving: game traffic (UDP) goes out first, everything else gets the rest.
# install.sh copies it to /usr/local/sbin and runs it as a service: sudo UPLOAD_MBIT=40 bash install.sh
# Usage: upload-shaper.sh start <measured upload in Mbit/s> | stop
set -euo pipefail

DEV=$(ip -o route show default | sed -n 's/.* dev \([^ ]*\).*/\1/p' | head -n 1)
[ -n "$DEV" ] || { echo "Keine Internet-Verbindung gefunden."; exit 1; }
off() { tc qdisc del dev "$DEV" root 2>/dev/null || true; } # the kernel puts its default back

case "${1:-}" in
  stop) off; exit 0;;
  start) ;;
  *) echo "Aufruf: $0 start <Mbit/s> | stop"; exit 1;;
esac
MBIT="${2:-}"
[[ "$MBIT" =~ ^[1-9][0-9]{0,4}$ ]] || { echo "Upload bitte als ganze Zahl in Mbit/s angeben."; exit 1; }

trap 'off; echo "Upload-Aufteilung nicht möglich, das Netz läuft normal weiter."' ERR # never leave half a setup
off
# 90 % of the line: the queue then builds up here, where it can be sorted, and not in the router
TOTAL=$((MBIT * 900))
tc qdisc add dev "$DEV" root handle 1: htb # traffic no filter matches (ARP) passes unlimited
tc class add dev "$DEV" parent 1: classid 1:1 htb rate "${TOTAL}kbit" ceil "${TOTAL}kbit"
tc class add dev "$DEV" parent 1:1 classid 1:10 htb rate "$((TOTAL * 9 / 10))kbit" ceil "${TOTAL}kbit" prio 0
tc class add dev "$DEV" parent 1:1 classid 1:20 htb rate "$((TOTAL / 10))kbit" ceil "${TOTAL}kbit" prio 1
tc class add dev "$DEV" parent 1: classid 1:30 htb rate 10gbit # home network
tc qdisc add dev "$DEV" parent 1:10 fq_codel
tc qdisc add dev "$DEV" parent 1:20 fq_codel # many small streams (steering, chat) stay ahead of a big download
tc qdisc add dev "$DEV" parent 1:30 fq_codel
for NET in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16; do
  tc filter add dev "$DEV" parent 1: protocol ip prio 1 u32 match ip dst "$NET" flowid 1:30
done
for NET in fe80::/10 fc00::/7 ff00::/8; do
  tc filter add dev "$DEV" parent 1: protocol ipv6 prio 2 u32 match ip6 dst "$NET" flowid 1:30
done
tc filter add dev "$DEV" parent 1: protocol ip prio 3 u32 match ip protocol 17 0xff flowid 1:10
tc filter add dev "$DEV" parent 1: protocol ipv6 prio 4 u32 match ip6 protocol 17 0xff flowid 1:10
tc filter add dev "$DEV" parent 1: protocol ip prio 5 u32 match u32 0 0 flowid 1:20
tc filter add dev "$DEV" parent 1: protocol ipv6 prio 6 u32 match u32 0 0 flowid 1:20
echo "Upload aufgeteilt auf $DEV: ${TOTAL} kbit/s, Spielverkehr zuerst."
