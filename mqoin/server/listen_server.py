#!/usr/bin/env python3
"""mQoin listen server: serves the web app, the block feed and listening rewards.

    python3 listen_server.py                      # demo blocks, rewards kept in a test ledger
    MQOIN_NODE_PORT=PORT python3 listen_server.py # read real blocks from a FrostQore node

Listening rewards are pi FrostQoins (3.14159265 FQN) after 300 seconds of playback,
counted from the app's heartbeats. In "ledger" mode a claim is written to
rewards.jsonl and nothing is paid. In "chain" mode (all MQOIN_PAYER_* settings
present) each claim becomes a real transfer on the zero-value FrostQore test chain:
qoinlocker signs it from the payer wallet and frostweaver mines it in a round.

Settings (environment):
  MQOIN_HOST, MQOIN_PORT        where to listen (default 127.0.0.1:8314)
  MQOIN_DATA                    folder for rewards.jsonl and payer state (default ./mqoin-data)
  MQOIN_NODE_PORT               qoin-node RPC port, read with `icelynx PORT [HEIGHT]`
  MQOIN_PAYER_WALLET            payer wallet file (QDEVSK01, made by qoinlocker or sinewallet)
  MQOIN_PAYER_ADDRESS           payer address (64 hex), also mines the payout rounds
  MQOIN_PAYER_INPUT             txid of a mature output the payer owns, used for the first payout
  MQOIN_PAYER_PASSWORD_FILE     file holding the payer wallet password (mode 600)
  MQOIN_COOLDOWN                seconds between claims for one address (default 3600)
  MQOIN_IP_DAILY                claims per IP address per day (default 6)
  MQOIN_GATE_PORT               open the listen-to-mine gateway on this port (needs MQOIN_NODE_PORT
                                on an OM-REHEARSAL node). Phones point QoinWeaver at HOST:GATE_PORT.
                                A share is passed to the node only while its payout address is
                                listening in FrostHum, so coins are minted only by listening.
  MQOIN_GATE_HOST               address the gateway listens on (default 0.0.0.0)
  MQOIN_SEALER=1                seal blocks on this node for a listener who mined in the current
                                block (picked at random, weighted by their shares). The block's
                                20% goes to its verifier nodes by consensus (to that listener only
                                if no verifier attested). No one is paid for running the node, and
                                with no one listening no blocks are sealed, so nothing is minted.
  MQOIN_MINER=1                 let this machine's own browser start real FrostWeaver rounds
                                (only from 127.0.0.1; one round at a time; needs MQOIN_NODE_PORT)
This is test software. Test coins have no value. Keep the node RPC on loopback.
"""
import hashlib, http.server, json, os, queue, re, secrets, subprocess, sys, threading, time
from pathlib import Path
from urllib.parse import parse_qs, urlparse

WEB = Path(__file__).resolve().parent.parent / 'web'
DATA = Path(os.environ.get('MQOIN_DATA', 'mqoin-data')).resolve()
REWARD_ATOMIC = 314159265            # floor(pi * 10^8)
REWARD = '3.14159265'
FEE_ATOMIC = 1000
LISTEN_SECONDS = 300
BEAT_MAX_GAP = 15                    # a heartbeat counts at most this many seconds
COOLDOWN = int(os.environ.get('MQOIN_COOLDOWN', 3600))
IP_DAILY = int(os.environ.get('MQOIN_IP_DAILY', 6))
NODE = os.environ.get('MQOIN_NODE_PORT')
GATE_PORT = int(os.environ['MQOIN_GATE_PORT']) if os.environ.get('MQOIN_GATE_PORT') and NODE else None
PAYER = {k: os.environ.get('MQOIN_PAYER_' + k) for k in ('WALLET', 'ADDRESS', 'INPUT', 'PASSWORD_FILE')}
MODE = 'chain' if NODE and all(PAYER.values()) else 'ledger'
HEX64 = re.compile(r'^[0-9a-f]{64}$')
TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
         '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json'}

lock = threading.Lock()
node_job = threading.Lock()   # one FrostWeaver round at a time on the node
sessions = {}       # id -> {address, ip, started, last, listened}
payouts = queue.Queue()


SOLFEGGIO = (174, 285, 396, 417, 528, 639, 741, 852, 963)
OWN_TONE = os.environ.get('MQOIN_TONE', '741')   # the operator wallet's solfeggio, for its own rounds

def run(*args, stdin=None, timeout=900, tone=None):
    env = dict(os.environ, QOIN_TONE=str(tone or OWN_TONE))
    p = subprocess.run([str(a) for a in args], input=stdin, capture_output=True, timeout=timeout, env=env)
    if p.returncode:
        raise RuntimeError(p.stderr.decode(errors='replace').strip() or 'command failed')
    return p.stdout.decode().strip()


# ---------- blocks ----------
_cache = {'at': 0, 'blocks': []}

def demo_blocks(n):
    tip = int(time.time()) // LISTEN_SECONDS
    return [{'height': h, 'hash': hashlib.sha3_256(f'MQOIN_DEMO_BLOCK_V1:{h}'.encode()).hexdigest(), 'demo': True}
            for h in range(tip - n + 1, tip + 1)]

def node_blocks(n):
    status = run('icelynx', NODE, timeout=30).split()
    count = int(status[2])
    out = []
    for h in range(max(0, count - n), count):
        line = run('icelynx', NODE, h, timeout=30).splitlines()[0]
        block = re.search(r'\bblock=([0-9a-f]{64})', line)
        tone = re.search(r'\bsealed_by=[0-9a-f]{64} tone=(\d+)Hz', line)
        if block:
            out.append({'height': h, 'hash': block.group(1), 'tone': int(tone.group(1)) if tone else None})
    return out

def blocks(n):
    with lock:
        if time.time() - _cache['at'] < 20 and len(_cache['blocks']) >= n:
            return _cache['blocks'][-n:]
    try:
        got = node_blocks(n) if NODE else demo_blocks(n)
    except Exception as e:   # node down: keep the app usable, say so in the feed
        print('node read failed:', e, file=sys.stderr)
        got = demo_blocks(n)
    with lock:
        _cache.update(at=time.time(), blocks=got)
    return got


# ---------- qoin.me names ----------
_names = {}
def qoin_me_name(address):
    """The name.qoin.me this address registered on the chain, or None. Cached for a minute."""
    if not NODE:
        return None
    hit = _names.get(address)
    if hit and time.time() - hit[1] < 60:
        return hit[0]
    try:
        with socket.create_connection(('127.0.0.1', int(NODE)), timeout=10) as s:
            qdev_send(s, 'handle ' + address)
            reply = qdev_read(s)
        name = reply if reply.endswith('.qoin.me') else None
    except Exception:
        name = None
    _names[address] = (name, time.time())
    return name


# ---------- reward ledger ----------
def ledger():
    f = DATA / 'rewards.jsonl'
    return [json.loads(l) for l in f.read_text().splitlines() if l.strip()] if f.exists() else []

def append(entry):
    with lock, open(DATA / 'rewards.jsonl', 'a') as f:
        f.write(json.dumps(entry, sort_keys=True) + '\n')

def update(entry_id, **fields):
    with lock:
        f = DATA / 'rewards.jsonl'
        rows = [json.loads(l) for l in f.read_text().splitlines() if l.strip()]
        for r in rows:
            if r['id'] == entry_id:
                r.update(fields)
        tmp = f.with_suffix('.tmp')
        tmp.write_text(''.join(json.dumps(r, sort_keys=True) + '\n' for r in rows))
        tmp.replace(f)


# ---------- chain payouts ----------
def payer_input():
    f = DATA / 'payer-input'
    return f.read_text().strip() if f.exists() else PAYER['INPUT']

def pay(entry):
    """One transfer per mining round: sign from the payer's last change output, then mine it."""
    password = Path(PAYER['PASSWORD_FILE']).read_bytes().strip() + b'\n'
    tip = run('icelynx', NODE, timeout=30).split()[3]
    out = DATA / f"{entry['id']}.tx"
    signed = run('qoinlocker', 'sign-qtst', PAYER['WALLET'], tip, payer_input(), entry['address'],
                 REWARD_ATOMIC, FEE_ATOMIC, out, stdin=password)
    txid = re.search(r'[0-9a-f]{64}', signed).group(0)
    with node_job:
        run('frostweaver', NODE, PAYER['ADDRESS'], 1, out, timeout=1200)
    (DATA / 'payer-input').write_text(txid)   # the change output pays the next listener
    return txid

def payout_worker():
    while True:
        entry = payouts.get()
        try:
            update(entry['id'], status='mining')
            update(entry['id'], status='paid', tx=pay(entry))
        except Exception as e:
            print('payout failed:', entry['id'], e, file=sys.stderr)
            update(entry['id'], status='failed: ' + str(e)[:120])


# ---------- real mining (FrostWeaver) ----------
MINER_ON = bool(NODE) and os.environ.get('MQOIN_MINER') == '1'
miner = {'running': False, 'address': None, 'part': None, 'sec': 0, 'wave': None, 'solved': False,
         'result': None, 'block': None, 'error': None, 'started': None}
PART = re.compile(r'Part (A|B) \w+ (\d+)s / 150s \| wave=([0-9a-f]{64}) solved=(\w+)')

def mine_round(address):
    try:
        with node_job:
            p = subprocess.Popen(['frostweaver', NODE, address, '1'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                 env=dict(os.environ, QOIN_TONE=OWN_TONE))
            for line in p.stdout:
                m = PART.search(line)
                with lock:
                    if m:
                        miner.update(part=m.group(1), sec=int(m.group(2)), wave=m.group(3), solved=m.group(4) == 'true')
                    elif 'hashes=' in line:
                        miner['result'] = line.strip()
            err = p.stderr.read().strip()
            code = p.wait()
        if code:
            raise RuntimeError(err or 'round ended without a block')
        status = run('icelynx', NODE, timeout=30).split()
        tip = int(status[2]) - 1
        line = run('icelynx', NODE, tip, timeout=30).splitlines()[0]
        found = re.search(r'\bblock=([0-9a-f]{64})', line)
        payout = re.search(r'\bpayout=([0-9.]+)', line)
        with lock:
            miner.update(block={'height': tip, 'hash': found.group(1) if found else None,
                                'payout': payout.group(1) if payout else None})
            _cache['at'] = 0
    except Exception as e:
        with lock:
            miner['error'] = str(e)[:200]
    finally:
        with lock:
            miner['running'] = False


# ---------- listen-to-mine gateway ----------
# QoinWeaver speaks the node's QDEV protocol: "QDEV", a 4-byte big-endian
# length, then one command; one request per connection. The node's own public
# port stays closed. This gateway passes read commands through and passes a
# share only while its owner is listening. The node's consensus then splits
# each block: 80% across the shares of the last 12 blocks (the sealing listener
# included) and 20% to the verifier nodes that rebuilt the parent block's sine,
# so the more people listen and mine, the less each one earns per block.
import socket, socketserver, struct
LISTEN_FRESH = 30            # a listener counts as listening for 30 s after a heartbeat
SHARES_PER_BLOCK = 4         # per address and parent, so no one fills the 32-share set alone
GATE_READS = {'status', 'share-job', 'verify-job', 'get', 'tape', 'balance', 'coins', 'reveal', 'resolve', 'handle'}
listening = {}               # address -> time of the last heartbeat while playing
listen_tone = {}             # address -> solfeggio (Hz) its wallet was made under, from the app
gate_counts = {}             # (address, parent) -> shares passed

def qdev_read(sock):
    head = b''
    while len(head) < 8:
        part = sock.recv(8 - len(head))
        if not part: raise ConnectionError('closed')
        head += part
    n = struct.unpack('>I', head[4:])[0]
    if head[:4] != b'QDEV' or not 0 < n <= 65536: raise ValueError('bad frame')
    body = b''
    while len(body) < n:
        part = sock.recv(n - len(body))
        if not part: raise ConnectionError('closed')
        body += part
    return body.decode()

def qdev_send(sock, text):
    data = text.encode()
    sock.sendall(b'QDEV' + struct.pack('>I', len(data)) + data)

def node_rpc(cmd):
    with socket.create_connection(('127.0.0.1', int(NODE)), timeout=20) as s:
        qdev_send(s, cmd)
        return qdev_read(s)

def gate(cmd, now=None):
    now = now or time.time()
    args = cmd.split()
    if not args:
        return 'ERR empty command'
    if args[0] in GATE_READS:
        return node_rpc(cmd)
    if args[0] == 'share' and len(args) == 5:
        parent, owner = args[1].lower(), args[2].lower()
        if not (HEX64.match(parent) and HEX64.match(owner) and args[3].isdigit() and args[4].isdigit()):
            return 'ERR malformed share'
        with lock:
            heard = listening.get(owner, 0)
            key = (owner, parent)
            if now - heard > LISTEN_FRESH:
                return 'ERR not listening: open FrostHum and play music with this payout address'
            if listen_tone.get(owner) != int(args[4]):
                return 'ERR the share must name the solfeggio this wallet was made under'
            if gate_counts.get(key, 0) >= SHARES_PER_BLOCK:
                return 'ERR share limit for this block reached; wait for the next block'
            gate_counts[key] = gate_counts.get(key, 0) + 1
            if len(gate_counts) > 10000:
                gate_counts.clear()
        reply = node_rpc(cmd)
        if reply.startswith('ERR '):
            with lock:
                gate_counts[key] -= 1
        return reply
    if args[0] == 'verify' and len(args) == 4:
        # Verifier nodes rebuild the parent block's sine and attest with RandomX
        # work; the node checks the proof. They need not be listening.
        if not (HEX64.match(args[1].lower()) and HEX64.match(args[2].lower()) and args[3].isdigit()):
            return 'ERR malformed verify'
        return node_rpc(cmd)
    return 'ERR not allowed through the listen gateway'

SEALER_ON = bool(NODE) and os.environ.get('MQOIN_SEALER') == '1'
sealer = {'rounds': 0, 'last_to': None, 'waiting': False, 'error': None}

def pick_sealer_payee():
    """A listener who has a share in the current block, weighted by shares; else anyone listening now."""
    try:
        parent = node_rpc('share-job').split()[0].lower()
    except Exception:
        parent = None
    now = time.time()
    with lock:
        weights = [(o, n) for (o, p), n in gate_counts.items() if p == parent and n > 0 and o in listen_tone]
        if not weights:
            weights = [(o, 1) for o, t in listening.items() if now - t <= LISTEN_FRESH and o in listen_tone]
    if not weights:
        return None
    total = sum(n for _, n in weights)
    r = secrets.randbelow(total)
    for owner, n in weights:
        if r < n:
            return owner
        r -= n

def sealer_loop():
    while True:
        payee = pick_sealer_payee()
        with lock:
            sealer['waiting'] = payee is None
        if payee is None:
            time.sleep(10)          # nobody listening: nothing is mined
            continue
        try:
            with node_job:
                run('frostweaver', NODE, payee, 1, timeout=1200, tone=listen_tone[payee])
            with lock:
                sealer.update(rounds=sealer['rounds'] + 1, last_to=payee, error=None)
                _cache['at'] = 0
        except Exception as e:
            with lock:
                sealer['error'] = str(e)[:160]
            time.sleep(15)


class GateHandler(socketserver.BaseRequestHandler):
    def handle(self):
        self.request.settimeout(20)
        try:
            cmd = qdev_read(self.request)
            try:
                reply = gate(cmd)
            except Exception as e:
                reply = 'ERR node unavailable' if isinstance(e, OSError) else 'ERR ' + str(e)[:120]
            qdev_send(self.request, reply)
        except Exception:
            pass

class GateServer(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = True


# ---------- HTTP ----------
class Handler(http.server.BaseHTTPRequestHandler):
    server_version = 'mqoin'

    def send(self, code, body, ctype='application/json'):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store' if ctype == 'application/json' else 'no-cache')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.end_headers()
        self.wfile.write(data)

    def err(self, code, msg):
        self.send(code, {'error': msg})

    def ip(self):
        fwd = self.headers.get('X-Forwarded-For') if os.environ.get('MQOIN_TRUST_PROXY') else None
        return (fwd.split(',')[0].strip() if fwd else self.client_address[0])

    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == '/api/config':
            return self.send(200, {'reward': REWARD, 'listen_seconds': LISTEN_SECONDS, 'mode': MODE, 'miner': MINER_ON,
                                   'gateway': GATE_PORT, 'sealer': SEALER_ON,
                                   'network': 'FrostQore test chain' if NODE else 'test chain'})
        if url.path == '/api/miner':
            with lock:
                return self.send(200, {'available': MINER_ON, **{k: v for k, v in miner.items()}})
        if url.path == '/api/blocks':
            n = max(1, min(48, int(parse_qs(url.query).get('n', ['12'])[0])))
            return self.send(200, {'blocks': blocks(n)})
        if url.path == '/api/name':
            a = parse_qs(url.query).get('address', [''])[0].lower()
            if not HEX64.match(a):
                return self.err(400, 'That is not a FrostQore address.')
            return self.send(200, {'name': qoin_me_name(a)})
        if url.path == '/api/rewards':
            a = parse_qs(url.query).get('address', [''])[0]
            if not HEX64.match(a):
                return self.err(400, 'That is not a FrostQore address.')
            return self.send(200, {'rewards': [r for r in ledger() if r['address'] == a]})
        path = (WEB / url.path.lstrip('/')).resolve() if url.path != '/' else WEB / 'index.html'
        if WEB not in path.parents and path != WEB / 'index.html' or not path.is_file():
            return self.err(404, 'not found')
        self.send(200, path.read_bytes(), TYPES.get(path.suffix, 'application/octet-stream'))

    def do_POST(self):
        try:
            n = int(self.headers.get('Content-Length', 0))
            body = json.loads(self.rfile.read(min(n, 4096)) or b'{}')
        except (ValueError, json.JSONDecodeError):
            return self.err(400, 'bad request')
        now = time.time()
        path = urlparse(self.path).path
        if path == '/api/miner/start':
            if not MINER_ON:
                return self.err(403, 'Mining needs a FrostQore node and MQOIN_MINER=1 on this machine.')
            if self.client_address[0] != '127.0.0.1':
                return self.err(403, 'Mining can only be started from the machine that runs it.')
            a = str(body.get('address', '')).lower()
            if not HEX64.match(a):
                return self.err(400, 'That is not a FrostQore address.')
            with lock:
                if miner['running']:
                    return self.err(409, 'A round is already running.')
                miner.update(running=True, address=a, part='A', sec=0, wave=None, solved=False,
                             result=None, block=None, error=None, started=int(now))
            threading.Thread(target=mine_round, args=(a,), daemon=True).start()
            return self.send(200, {'started': True})
        if path == '/api/listen/start':
            a = str(body.get('address', '')).lower()
            if not HEX64.match(a):
                return self.err(400, 'That is not a FrostQore address.')
            sid = secrets.token_hex(16)
            with lock:
                for k in [k for k, s in sessions.items() if now - s['last'] > 3600]:
                    del sessions[k]
                sessions[sid] = {'address': a, 'ip': self.ip(), 'started': now, 'last': now, 'listened': 0.0}
            return self.send(200, {'session': sid, 'listened': 0})
        with lock:
            s = sessions.get(str(body.get('session', '')))
        if not s:
            return self.err(410, 'Listening session ended. Press play to start a new one.')
        if path == '/api/listen/beat':
            with lock:
                gap = now - s['last']
                s['listened'] = min(LISTEN_SECONDS, s['listened'] + min(gap, BEAT_MAX_GAP))
                s['last'] = now
                listening[s['address']] = now
                if int(body.get('tone') or 0) in SOLFEGGIO:
                    listen_tone[s['address']] = int(body['tone'])
            return self.send(200, {'listened': int(s['listened'])})
        if path == '/api/listen/claim':
            if s['listened'] < LISTEN_SECONDS or now - s['started'] < LISTEN_SECONDS:
                return self.err(403, 'Keep listening: the reward needs 5 full minutes.')
            rows = ledger()
            if any(r['address'] == s['address'] and now - r['at'] < COOLDOWN for r in rows):
                return self.err(429, f'This wallet already earned a reward in the last {COOLDOWN // 60} minutes.')
            if sum(1 for r in rows if r.get('ip_hash') == iphash(s['ip']) and now - r['at'] < 86400) >= IP_DAILY:
                return self.err(429, 'Daily reward limit reached for this network.')
            entry = {'id': secrets.token_hex(8), 'address': s['address'], 'amount': REWARD, 'atomic': REWARD_ATOMIC,
                     'at': int(now), 'ip_hash': iphash(s['ip']),
                     'status': 'queued' if MODE == 'chain' else 'recorded (test ledger)'}
            append(entry)
            with lock:
                sessions.pop(str(body['session']), None)
            if MODE == 'chain':
                payouts.put(entry)
                msg = f'{REWARD} FQN is queued. It is paid in the next mining round, about 5 minutes.'
            else:
                msg = f'{REWARD} FQN is recorded in the test ledger. It is paid once the payer wallet is connected.'
            return self.send(200, {'message': msg, 'reward': entry})
        self.err(404, 'not found')


SALT = secrets.token_bytes(16)
def iphash(ip):
    salt_file = DATA / 'ip-salt'
    if not salt_file.exists():
        salt_file.write_bytes(SALT)
    return hashlib.sha3_256(salt_file.read_bytes() + ip.encode()).hexdigest()[:16]


def main():
    DATA.mkdir(parents=True, exist_ok=True)
    if MODE == 'chain':
        for e in ledger():
            if e.get('status') in ('queued', 'mining'):
                payouts.put(e)
        threading.Thread(target=payout_worker, daemon=True).start()
    if SEALER_ON:
        threading.Thread(target=sealer_loop, daemon=True).start()
        print('sealer on: the 20% goes to a listener each block', flush=True)
    if GATE_PORT:
        g = GateServer((os.environ.get('MQOIN_GATE_HOST', '0.0.0.0'), GATE_PORT), GateHandler)
        threading.Thread(target=g.serve_forever, daemon=True).start()
        print(f'listen-to-mine gateway on port {GATE_PORT}', flush=True)
    host, port = os.environ.get('MQOIN_HOST', '127.0.0.1'), int(os.environ.get('MQOIN_PORT', 8314))
    print(f'mQoin on http://{host}:{port}  mode={MODE}  blocks={"node " + NODE if NODE else "demo"}', flush=True)
    http.server.ThreadingHTTPServer((host, port), Handler).serve_forever()


if __name__ == '__main__':
    main()
