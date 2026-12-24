"""Runs the listen server in ledger mode with a 3-second listen rule."""
import importlib.util, json, sys, tempfile, threading, time, urllib.request, urllib.error, os
from pathlib import Path

tmp = tempfile.mkdtemp()
os.environ['MQOIN_DATA'] = tmp
spec = importlib.util.spec_from_file_location('ls', Path(__file__).parent.parent / 'server' / 'listen_server.py')
ls = importlib.util.module_from_spec(spec); spec.loader.exec_module(ls)
ls.LISTEN_SECONDS = 3
ls.DATA.mkdir(parents=True, exist_ok=True)
srv = ls.http.server.ThreadingHTTPServer(('127.0.0.1', 0), ls.Handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = f'http://127.0.0.1:{srv.server_address[1]}'

def call(path, body=None):
    req = urllib.request.Request(base + path, data=None if body is None else json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read())

assert call('/api/config')[1]['reward'] == '3.14159265'
assert len(call('/api/blocks?n=5')[1]['blocks']) == 5
with urllib.request.urlopen(base + '/') as r: assert b'mQoin' in r.read()
assert urllib.request.urlopen(base + '/sine4.js').status == 200
try: urllib.request.urlopen(base + '/../server/listen_server.py'); raise SystemExit('path escape')
except urllib.error.HTTPError as e: assert e.code == 404
addr = 'ab' * 32
assert call('/api/listen/start', {'address': 'nope'})[0] == 400
sid = call('/api/listen/start', {'address': addr})[1]['session']
assert call('/api/listen/claim', {'session': sid})[0] == 403        # too early
for _ in range(4):
    time.sleep(1); code, r = call('/api/listen/beat', {'session': sid}); assert code == 200
code, r = call('/api/listen/claim', {'session': sid})
assert code == 200 and r['reward']['amount'] == '3.14159265', r
assert call('/api/listen/claim', {'session': sid})[0] == 410        # session used
sid = call('/api/listen/start', {'address': addr})[1]['session']
for _ in range(4): time.sleep(1); call('/api/listen/beat', {'session': sid})
assert call('/api/listen/claim', {'session': sid})[0] == 429        # cooldown
rows = call('/api/rewards?address=' + addr)[1]['rewards']
assert len(rows) == 1 and rows[0]['status'].startswith('recorded'), rows
print('PASS listen server: start, beats, early claim refused, pi FQN recorded, reuse and cooldown refused')
