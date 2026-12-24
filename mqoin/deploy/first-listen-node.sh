#!/usr/bin/env bash
# The first FrostHum listen node: a zero-value FrostQore OM-REHEARSAL node, a
# block sealer, and the FrostHum app with its listen-to-mine gateway.
#
# On a fresh Ubuntu or Debian server, as root, from a checkout of this branch:
#   sudo bash mqoin/deploy/first-listen-node.sh OPERATOR_ADDRESS
#
# OPERATOR_ADDRESS is the 64-hex address that receives the sealer's 20% of
# each block. Listeners earn the other 80%, split across everyone whose
# shares landed in the last 12 blocks, and a share only gets through while
# its address is listening in FrostHum.
#
# Afterwards:
#   app and API  http://SERVER:8314       (put HTTPS in front for passkeys and Drive)
#   miners       SERVER:47110             (QoinWeaver: NODE HOST:PORT)
# The node's own RPC stays on 127.0.0.1. Test coins have no value.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "run with sudo" >&2; exit 1; }
OP=${1:-}
[[ $OP =~ ^[0-9a-f]{64}$ ]] || { echo "usage: sudo bash $0 OPERATOR_ADDRESS (64 hex characters)" >&2; exit 1; }
HERE=$(cd "$(dirname "$0")/.." && pwd)          # the mqoin folder of this checkout
SRC=/opt/src
NODE_PORT=35540 GATE_PORT=47110 WEB_PORT=8314

echo "== packages"
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq build-essential cmake git curl python3 ca-certificates >/dev/null

echo "== Rust 1.88 (for this build only)"
export RUSTUP_HOME=$SRC/rustup CARGO_HOME=$SRC/cargo PATH=$SRC/cargo/bin:$PATH
mkdir -p "$SRC"
[[ -x $SRC/cargo/bin/cargo ]] || curl -fsSL https://sh.rustup.rs | sh -s -- -y -q --profile minimal --default-toolchain 1.88.0 --no-modify-path

echo "== FrostQore"
if [[ -d $SRC/frost-qore/.git ]]; then git -C "$SRC/frost-qore" pull -q --ff-only; else git clone -q https://github.com/FrosTether/frost-qore "$SRC/frost-qore"; fi
(cd "$SRC/frost-qore" && cargo build -q --release --locked -p qoin-node -p icelynx -p frostweaver)
install -m 755 "$SRC/frost-qore/target/release/"{qoin-node,icelynx,frostweaver} /usr/local/bin/

echo "== FrostHum app"
rm -rf /opt/frosthum.new && mkdir -p /opt/frosthum.new
cp -r "$HERE/web" "$HERE/server" /opt/frosthum.new/
rm -rf /opt/frosthum && mv /opt/frosthum.new /opt/frosthum

echo "== services"
cat > /etc/systemd/system/frosthum-node.service <<EOF
[Unit]
Description=FrostHum test node (FrostQore OM-REHEARSAL, zero value, loopback RPC only)
After=network.target
[Service]
DynamicUser=yes
StateDirectory=frosthum-node
ExecStart=/usr/local/bin/qoin-node /var/lib/frosthum-node $NODE_PORT OM-REHEARSAL
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
Restart=on-failure
[Install]
WantedBy=multi-user.target
EOF
cat > /etc/systemd/system/frosthum-sealer.service <<EOF
[Unit]
Description=FrostHum block sealer (FrostWeaver rounds, 20% to the operator)
After=frosthum-node.service
Requires=frosthum-node.service
[Service]
DynamicUser=yes
ExecStart=/usr/local/bin/frostweaver $NODE_PORT $OP 512
Nice=10
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
Restart=always
RestartSec=5
[Install]
WantedBy=multi-user.target
EOF
cat > /etc/systemd/system/frosthum-listen.service <<EOF
[Unit]
Description=FrostHum app, listening rewards and listen-to-mine gateway
After=frosthum-node.service
[Service]
DynamicUser=yes
StateDirectory=frosthum-listen
Environment=MQOIN_DATA=/var/lib/frosthum-listen MQOIN_HOST=0.0.0.0 MQOIN_PORT=$WEB_PORT
Environment=MQOIN_NODE_PORT=$NODE_PORT MQOIN_GATE_PORT=$GATE_PORT MQOIN_GATE_HOST=0.0.0.0
ExecStart=/usr/bin/python3 /opt/frosthum/server/listen_server.py
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
Restart=on-failure
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now frosthum-node frosthum-sealer frosthum-listen

echo "== check"
for _ in $(seq 1 30); do icelynx $NODE_PORT >/dev/null 2>&1 && break; sleep 1; done
icelynx $NODE_PORT || { journalctl -u frosthum-node -n 20 --no-pager; exit 1; }
command -v ufw >/dev/null && ufw status | grep -q active && ufw allow $WEB_PORT/tcp >/dev/null && ufw allow $GATE_PORT/tcp >/dev/null
IP=$(curl -fsS -4 --max-time 5 https://api.ipify.org || hostname -I | cut -d' ' -f1)
echo
echo "FrostHum is up on test coins."
echo "  App:    http://$IP:$WEB_PORT"
echo "  Miners: $IP:$GATE_PORT   (in QoinWeaver, NODE HOST:PORT)"
