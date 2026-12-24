"""Listen-to-mine gateway against a fake FrostQore node speaking QDEV."""
import importlib.util, os, socket, socketserver, struct, tempfile, threading, time
from pathlib import Path

seen = []
class FakeNode(socketserver.BaseRequestHandler):
    def handle(self):
        h = self.request.recv(8); n = struct.unpack('>I', h[4:])[0]
        cmd = self.request.recv(n).decode(); seen.append(cmd)
        out = ('OM-REHEARSAL ' + 'ab' * 32 + ' 7') if cmd == 'status' else ('queued for next template on this parent' if cmd.startswith('share') else 'ERR no')
        d = out.encode(); self.request.sendall(b'QDEV' + struct.pack('>I', len(d)) + d)
node = socketserver.ThreadingTCPServer(('127.0.0.1', 0), FakeNode)
threading.Thread(target=node.serve_forever, daemon=True).start()

os.environ.update(MQOIN_DATA=tempfile.mkdtemp(), MQOIN_NODE_PORT=str(node.server_address[1]), MQOIN_GATE_PORT='1')
spec = importlib.util.spec_from_file_location('ls', Path(__file__).parent.parent / 'server' / 'listen_server.py')
ls = importlib.util.module_from_spec(spec); spec.loader.exec_module(ls)
gate = ls.GateServer(('127.0.0.1', 0), ls.GateHandler)
threading.Thread(target=gate.serve_forever, daemon=True).start()

def rpc(cmd):
    with socket.create_connection(gate.server_address, timeout=5) as s:
        ls.qdev_send(s, cmd); return ls.qdev_read(s)

owner, parent = 'cd' * 32, 'ef' * 32
assert rpc('status').startswith('OM-REHEARSAL')
assert 'not listening' in rpc(f'share {parent} {owner} 42')
assert not any(c.startswith('share') for c in seen)            # nothing reached the node
ls.listening[owner] = time.time()                              # a heartbeat while playing
assert rpc(f'share {parent} {owner} 42').startswith('queued')
for i in range(3): rpc(f'share {parent} {owner} {43 + i}')
assert 'limit' in rpc(f'share {parent} {owner} 99')             # 4 shares per block per address
assert 'not allowed' in rpc('template ' + owner)                # mining-round commands stay private
ls.listening[owner] = time.time() - 60                          # stopped listening
assert 'not listening' in rpc(f'share {"aa" * 32} {owner} 7')
print('PASS listen gateway: reads pass, shares only while listening, 4 per block, private commands refused')
