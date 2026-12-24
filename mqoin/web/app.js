import * as S from './sine4.js';
import * as T from './tones.js';
import * as M from './miner.js';

const $ = (id) => document.getElementById(id);
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const LISTEN_NEEDED = 300;
const BEAT_EVERY = 10;

const state = {
  config: { reward: '3.14159265', listen_seconds: LISTEN_NEEDED, mode: 'offline', network: 'test chain' },
  server: false,
  blocks: [],
  current: null,      // index into blocks
  started: 0,         // ctx time when the track started at offset 0
  playing: false,
  address: localStorage.getItem('mqoin.address') || null,
  session: null,
  listened: 0,        // seconds counted locally (mirrors the server count)
  lastTick: 0,
  upload: null,       // {audio, plan}
};

let ctx, master, voice, bedVoice;
function audio() {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = Number($('vol').value);
    master.connect(ctx.destination);
    voice = new T.BlockVoice(ctx, master);
    bedVoice = new T.BlockVoice(ctx, master);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `server said ${res.status}`);
  return data;
}

// ---------- blocks ----------
async function loadBlocks() {
  try {
    state.config = await api('/api/config');
    state.server = true;
    const { blocks } = await api('/api/blocks?n=12');
    state.blocks = blocks;
  } catch {
    state.server = false;
    state.blocks = T.demoBlocks(12);
  }
  const demo = state.blocks.some((b) => b.demo);
  $('net').textContent = `${state.config.network || 'test chain'} · zero value${demo ? ' · demo blocks' : ''}`;
  $('srv').textContent = state.server
    ? (state.config.mode === 'chain' ? 'Rewards are paid on the test chain.' : 'Rewards are recorded in the test ledger until the payer wallet is connected.')
    : 'No mQoin server found, so rewards are off and the blocks are demo blocks.';
  renderBlocks();
  $('play').disabled = false;
}

function renderBlocks() {
  const list = $('blocks');
  list.replaceChildren();
  state.blocks.forEach((b, i) => {
    const p = T.plan(b, state.blocks[i - 1]);
    const li = document.createElement('li');
    li.className = 'card' + (i === state.current ? ' on' : '');
    const btn = document.createElement('button');
    btn.textContent = i === state.current && state.playing ? '❚❚' : '▶';
    btn.setAttribute('aria-label', `Play block ${b.height}`);
    btn.onclick = () => (i === state.current && state.playing ? pause() : playBlock(i, 0));
    const meta = document.createElement('div');
    const title = document.createElement('p');
    title.className = 'card-title';
    title.textContent = p.title;
    const sub = document.createElement('p');
    sub.className = 'card-sub';
    sub.textContent = `${b.hash.slice(0, 16)}…  ·  links in at ${p.intro.carrier} Hz, out at ${p.outro.carrier} Hz`;
    meta.append(title, sub);
    li.append(btn, meta);
    list.append(li);
  });
}

function playBlock(i, offset) {
  audio();
  stopUpload();
  state.current = i;
  const b = state.blocks[i];
  const p = T.plan(b, state.blocks[i - 1]);
  state.plan = p;
  state.started = ctx.currentTime - offset;
  voice.play(p, offset, 0.5);
  state.playing = true;
  $('track-title').textContent = p.title;
  $('play').textContent = 'Pause';
  renderBlocks();
  startListening();
}

function pause() {
  if (!state.playing) return;
  if (state.upload) state.upload.audio.pause();
  voice?.stop(); bedVoice?.stop();
  state.playing = false;
  state.pausedAt = ctx ? ctx.currentTime - state.started : 0;
  $('play').textContent = 'Play';
  renderBlocks();
}

$('play').onclick = () => {
  if (state.playing) return pause();
  if (state.upload) return resumeUpload();
  if (state.current === null) return playBlock(state.blocks.length - 1, 0);
  playBlock(state.current, state.pausedAt || 0);
};
$('vol').oninput = (e) => { if (master) master.gain.value = Number(e.target.value); };

// ---------- uploads (stay local) ----------
const uploads = [];
$('upload').onchange = (e) => {
  for (const f of e.target.files) uploads.push({ name: f.name, url: URL.createObjectURL(f) });
  renderUploads();
  e.target.value = '';
};
function renderUploads() {
  const list = $('uploads');
  list.replaceChildren();
  uploads.forEach((u, i) => {
    const li = document.createElement('li');
    li.className = 'card';
    const btn = document.createElement('button');
    btn.textContent = '▶';
    btn.setAttribute('aria-label', `Play ${u.name}`);
    btn.onclick = () => playUpload(i);
    const t = document.createElement('p');
    t.className = 'card-title';
    t.textContent = u.name;
    li.append(btn, t);
    list.append(li);
  });
}
function playUpload(i) {
  audio();
  pause();
  stopUpload();
  const u = uploads[i];
  const el = new Audio(u.url);
  const src = ctx.createMediaElementSource(el);
  src.connect(master);
  const tip = state.blocks[state.blocks.length - 1];
  const p = T.plan(tip, state.blocks[state.blocks.length - 2]);
  state.plan = p;
  state.upload = { audio: el, plan: p };
  el.onended = () => { stopUpload(); pause(); };
  resumeUpload();
  $('track-title').textContent = `${u.name} over ${p.body.carrier} Hz`;
}
function resumeUpload() {
  const u = state.upload;
  u.audio.play();
  state.started = ctx.currentTime - T.LINK_SECONDS - 1; // sit in the body section
  bedVoice.play(u.plan, T.LINK_SECONDS + 1, Number($('bed').value) * 2);
  state.playing = true;
  $('play').textContent = 'Pause';
  startListening();
}
function stopUpload() {
  if (!state.upload) return;
  state.upload.audio.pause();
  bedVoice?.stop();
  state.upload = null;
}
$('bed').oninput = (e) => { if (state.upload && state.playing) bedVoice.setLevel(Number(e.target.value) * 2); };

// ---------- scope and clock ----------
const scope = $('scope'), g = scope.getContext('2d');
function frame() {
  requestAnimationFrame(frame);
  const w = scope.width, h = scope.height;
  g.clearRect(0, 0, w, h);
  let t = state.playing && ctx ? ctx.currentTime - state.started : state.pausedAt || 0;
  if (state.upload) t = T.LINK_SECONDS + 1;
  const now = state.plan ? T.at(state.plan, Math.min(t, T.TRACK_SECONDS - 0.01)) : null;
  if (now) {
    $('ear-l').textContent = `${now.left} Hz`;
    $('ear-r').textContent = `${+(now.right).toFixed(2)} Hz`;
    $('ear-d').textContent = `${now.beat} Hz`;
    $('ear-s').textContent = now.section;
  }
  if (!state.upload) $('time').textContent = `${fmt(Math.max(0, t))} / ${fmt(T.TRACK_SECONDS)}`;
  // draw both ears as slowed-down sines and their beat envelope
  const phase = (ctx ? ctx.currentTime : performance.now() / 1000);
  const draw = (freq, color, y0) => {
    g.strokeStyle = color; g.lineWidth = 2; g.beginPath();
    for (let x = 0; x <= w; x += 2) {
      const y = y0 + Math.sin((x / w) * freq / 40 * Math.PI * 2 + phase * 2) * h * 0.18;
      x ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.stroke();
  };
  if (now && state.playing) {
    draw(now.left, '#3de7fa', h * 0.3);
    draw(now.right, '#ffc178', h * 0.7);
    const env = 0.5 + 0.5 * Math.cos(phase * Math.PI * 2 * Math.min(now.beat, 12) / 4);
    g.fillStyle = `rgba(190, 140, 255, ${0.08 + 0.25 * env})`;
    g.fillRect(0, h * 0.47, w, h * 0.06);
  } else {
    g.strokeStyle = '#293340'; g.beginPath(); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke();
  }
  // advance to the next block, so the tangle plays straight through
  if (state.playing && !state.upload && t >= T.TRACK_SECONDS && state.current !== null) {
    if (state.current + 1 < state.blocks.length) playBlock(state.current + 1, T.LINK_SECONDS);
    else refreshThenContinue();
  }
}
let refreshing = false;
async function refreshThenContinue() {
  if (refreshing) return;
  refreshing = true;
  const tipHash = state.blocks[state.blocks.length - 1].hash;
  await loadBlocks();
  refreshing = false;
  const i = state.blocks.findIndex((b) => b.hash === tipHash);
  if (i >= 0 && i + 1 < state.blocks.length) playBlock(i + 1, T.LINK_SECONDS);
  else pause(); // no newer block yet
}
requestAnimationFrame(frame);

// ---------- listening rewards ----------
async function startListening() {
  if (!state.address || !state.server || state.session) return;
  try {
    const s = await api('/api/listen/start', { address: state.address });
    state.session = s.session;
    state.listened = s.listened || 0;
  } catch (e) {
    $('reward-text').textContent = e.message;
  }
}
setInterval(async () => {
  const visible = document.visibilityState === 'visible';
  if (!state.playing || !visible) return;
  if (!state.server || !state.session) {
    state.listened = Math.min(LISTEN_NEEDED, state.listened + BEAT_EVERY);
    return showReward();
  }
  try {
    const r = await api('/api/listen/beat', { session: state.session, block: state.plan?.hash || '' });
    state.listened = r.listened;
  } catch (e) {
    state.session = null;
    $('reward-text').textContent = e.message;
  }
  showReward();
}, BEAT_EVERY * 1000);

function showReward() {
  const need = state.config.listen_seconds || LISTEN_NEEDED;
  const done = Math.min(state.listened, need);
  $('bar-fill').style.width = `${(100 * done) / need}%`;
  const ready = done >= need && state.server && state.session && state.address;
  $('claim').disabled = !ready;
  if (!state.address) $('reward-text').textContent = 'Make or open a wallet below to earn while you listen.';
  else if (!state.server) $('reward-text').textContent = `Listened ${fmt(done)} of ${fmt(need)}. Rewards need the mQoin server.`;
  else if (ready) $('reward-text').textContent = `You listened for ${fmt(need)}. Claim ${state.config.reward} FQN.`;
  else $('reward-text').textContent = `Listened ${fmt(done)} of ${fmt(need)} for ${state.config.reward} FQN.`;
}
$('claim').onclick = async () => {
  $('claim').disabled = true;
  try {
    const r = await api('/api/listen/claim', { session: state.session });
    state.session = null;
    state.listened = 0;
    $('reward-text').textContent = r.message;
    await loadRewards();
    if (state.playing) startListening();
  } catch (e) {
    $('reward-text').textContent = e.message;
  }
  showReward();
};
async function loadRewards() {
  if (!state.server || !state.address) return;
  try {
    const { rewards } = await api(`/api/rewards?address=${state.address}`);
    const ul = $('rewards');
    ul.replaceChildren(...rewards.slice(-5).reverse().map((r) => {
      const li = document.createElement('li');
      li.textContent = `${r.amount} FQN · ${r.status}${r.tx ? ' · tx ' + r.tx.slice(0, 12) + '…' : ''} · ${new Date(r.at * 1000).toLocaleString()}`;
      return li;
    }));
  } catch { /* the list is optional */ }
}

// ---------- wallet ----------
let fresh = null; // {seed, wallet}: only in memory, only right after making it
function wavUrl(kind, payload) {
  return URL.createObjectURL(new Blob([S.toWav(S.render(kind, payload))], { type: 'audio/wav' }));
}
function showWallet() {
  const have = !!state.address;
  $('wallet-none').hidden = have;
  $('wallet-have').hidden = !have;
  if (have) {
    $('addr').textContent = state.address;
    $('dl-addr').href = wavUrl('address', S.unhex(state.address));
  }
  $('keybox').hidden = !fresh;
  if (fresh) $('dl-key').href = wavUrl('key', fresh.seed);
  showReward();
  loadRewards();
}
function setAddress(a) {
  state.address = a;
  state.session = null;
  if (a) localStorage.setItem('mqoin.address', a); else localStorage.removeItem('mqoin.address');
  showWallet();
  if (a && state.playing) startListening();
}
$('make').onclick = () => {
  const seed = S.newSeed();
  const w = S.walletFromSeed(seed);
  // read the sound back before showing it, so a bad render can never cost a key
  const [L] = S.render('key', seed);
  const back = S.decode('key', L);
  if (S.hex(back) !== S.hex(seed)) throw new Error('wallet sound failed its own check');
  fresh = { seed, wallet: w };
  setAddress(w.address);
};
$('open').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const { samples, rate } = S.fromWav(new Uint8Array(await f.arrayBuffer()));
    const seed = S.decode('key', samples, rate);
    setAddress(S.walletFromSeed(seed).address);
    seed.fill(0);
  } catch (err) {
    alert(err.message);
  }
};
function playSound(kind, payload, level) {
  audio();
  const [L, R] = S.render(kind, payload, ctx.sampleRate);
  const buf = ctx.createBuffer(2, L.length, ctx.sampleRate);
  buf.copyToChannel(L, 0); buf.copyToChannel(R, 1);
  const src = ctx.createBufferSource(), gain = ctx.createGain();
  gain.gain.value = level;
  src.buffer = buf;
  src.connect(gain).connect(ctx.destination);
  src.start();
}
$('play-addr').onclick = () => playSound('address', S.unhex(state.address), 0.3);
$('play-key').onclick = () => fresh && playSound('key', fresh.seed, 0.15);
$('forget').onclick = () => {
  if (fresh && !confirm('If you have not saved your key sound, this wallet and its coins are gone for good. Forget it anyway?')) return;
  fresh?.seed.fill(0);
  fresh = null;
  setAddress(null);
};
window.addEventListener('beforeunload', (e) => { if (fresh) { e.preventDefault(); e.returnValue = ''; } });
$('dl-key').addEventListener('click', () => setTimeout(() => {
  $('keybox').querySelector('p').insertAdjacentHTML('beforeend', ' <em>Saved. Open it with “Open my wallet sound” to check it before you use this address.</em>');
}, 50), { once: true });

// ---------- FrostWeaver miner (real rounds only) ----------
const weave = new M.Weave($('weave'));
let weaveSound = null, rewardVoice = null, lastBlock = null;
async function pollMiner() {
  let m;
  try { m = await api('/api/miner'); } catch {
    $('mine-status').textContent = 'Mining needs the mQoin server with a FrostQore node.';
    return;
  }
  const r = M.progress(m), plan = M.planFor(m);
  weave.set(r, plan);
  if (ctx && weaveSound) weaveSound.set(r, plan?.body.carrier);
  $('mine').disabled = !m.available || m.running || !state.address;
  if (!m.available) $('mine-status').textContent = 'Mining is off on this server. It needs a node and MQOIN_MINER=1.';
  else if (!state.address) $('mine-status').textContent = 'Make or open a wallet to mine to it.';
  else if (m.error) $('mine-status').textContent = `The round stopped: ${m.error}`;
  else if (m.block?.hash) {
    $('mine-status').textContent = `Block ${m.block.height} accepted. Reward ${m.block.payout || ''} FQN. Its sound is playing.`;
    if (lastBlock !== m.block.hash && ctx) {
      lastBlock = m.block.hash;
      weaveSound?.stop();
      rewardVoice = rewardVoice || new T.BlockVoice(ctx, master);
      rewardVoice.play(T.plan({ height: m.block.height, hash: m.block.hash }), 0, 0.5);
    }
  } else if (m.running) {
    $('mine-status').textContent = m.part === 'A'
      ? `Part A: writing the wave, ${m.sec} of 150 s`
      : `Part B: RandomX search, ${m.sec} of 150 s${m.solved ? ', solution found, finishing the round' : ''}`;
  } else $('mine-status').textContent = 'Ready. A round takes 5 minutes.';
}
$('mine').onclick = async () => {
  audio();
  weaveSound = weaveSound || new M.WeaveSound(ctx, master);
  rewardVoice?.stop();
  try { await api('/api/miner/start', { address: state.address }); } catch (e) { $('mine-status').textContent = e.message; }
  pollMiner();
};
setInterval(pollMiner, 3000);
pollMiner();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
showWallet();
loadBlocks();
