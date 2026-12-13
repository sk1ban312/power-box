import { createScene } from './scene.js';

const BASE = 'eama/pb7q3x', BROKER = 'wss://broker.hivemq.com:8884/mqtt';
const $ = (id) => document.getElementById(id);
const fmt = (x, d, u) => (x == null || isNaN(x)) ? '—' : `${Number(x).toFixed(d)} ${u}`;
const tot = (s) => (s.j ?? 0) + (s.m ?? 0) + (s.l ?? 0);
const motTxt = (s) => s.es ? 'Off · E-STOP' : s.tr ? 'Tripped' : s.mo ? 'On' : 'Off';
const upTxt = (u) => u == null ? '—' : u >= 3600 ? `${Math.floor(u / 3600)} h ${Math.floor(u % 3600 / 60)} min` : `${Math.floor(u / 60)} min ${u % 60} s`;

const PARTS = [
  { n: 1, t: 'Power in', d: '12 V from the wall adapter enters here and goes through the main protection.',
    k: [['Main fuse', '20 A'], ['Reverse polarity', 'blocked by a MOSFET'], ['Surge clamp', '21 V'], ['Max load', '195 W']],
    live: (s) => [['Input', fmt(s.v, 2, 'V')], ['Total power', fmt(s.v * tot(s), 1, 'W')]] },
  { n: 2, t: 'Jetson line', d: 'A separate fused line, so a stalled servo can’t reset the computer.',
    k: [['Fuse', '5 A'], ['Current sensor', 'INA226, 0.125 mA steps'], ['Hold-up capacitor', '1000 µF']],
    live: (s) => [['Jetson current', fmt(s.j, 2, 'A')], ['Jetson power', fmt(s.v * s.j, 1, 'W')]] },
  { n: 3, t: 'Motor line', d: 'Feeds the 4 servos and the stepper through a switch that the ESP32 controls.',
    k: [['Ports', '6, each with a resettable fuse'], ['Overcurrent trip', '8 A within 40 ms'], ['Soft start', '0.4 ms ramp, no spike']],
    live: (s) => [['Motor current', fmt(s.m, 2, 'A')], ['Switch', motTxt(s)]] },
  { n: 4, t: 'E-STOP', d: 'Cuts motor power in hardware. No software in the loop, and the Jetson keeps running.',
    k: [['Reaction', '≈ 3 ms'], ['Cut wire', 'counts as stop'], ['After release', 'motors stay off until re-enabled']],
    live: (s) => [['State', s.es ? 'STOP' : 'Run']] },
  { n: 5, t: 'ESP32', d: 'The brain of the box: reads the sensors, runs the protection and streams this page.',
    k: [['Sensors', '2 × INA226'], ['Links', 'Wi-Fi to this page, UART to the Jetson'], ['5 V supply', 'switching regulator, 0.2 W loss']],
    live: () => [['Link', link.online ? 'Online' : 'Offline'], ['Uptime', upTxt(link.s?.up)], ['Wi-Fi', link.s ? `${link.s.rs} dBm` : '—'], ['Reply', link.ms ? `${link.ms} ms` : '—']] },
  { n: 6, t: 'Status lights', d: 'PWR, JETSON and MOTORS on the front. Blinking means tripped or E-STOP.',
    k: [['Current per light', '3.6 mA']], leds: true },
  { n: 7, t: 'Temperature', d: 'A thermistor on the board tracks the heat from the MOSFETs.',
    k: [['Sensor', '10 kΩ NTC'], ['Range', '0–80 °C']], live: (s) => [['Board', fmt(s.T, 1, '°C')]] },
  { n: 8, t: 'Connectors', d: 'One cable from the wall, everything else plugs into the sides.',
    k: [['Back', '12 V in, USB-C'], ['Right', '4 servos, servo bus, stepper, Teensy'], ['Left', 'Jetson power, UART'], ['Front', 'E-STOP, status lights']] }
];
const INSIDE = new Set([1, 2, 3, 5, 7]);

// ---------- state ----------
let mode = 'demo', sel = null;
const demo = { v: 12.07, j: 2.7, m: 0.4, l: 0.22, wh: 0, T: 31, mo: 1, tr: 0, es: 0, up: 0, stall: 0 };
const link = { online: false, s: null, t: 0, ms: 0, seen: {}, pend: {} };

function demoTick(dt) {
  const t = performance.now() / 1000, ph = t % 7, mv = ph < 2.5 ? Math.sin(ph / 2.5 * Math.PI) : 0;
  const live = demo.mo && !demo.tr && !demo.es, n = (a) => a * (Math.random() * 2 - 1);
  demo.j = 2.55 + 0.25 * Math.sin(t * 0.7) + n(0.05);
  demo.m = live ? (demo.stall > t ? 10.8 : 0.4 + 4.1 * mv + n(0.06)) : 0;
  demo.l = 0.22 + n(0.01);
  demo.v = 12.1 - 0.012 * (demo.j + demo.m + demo.l) + n(0.005);
  demo.T = 30 + 0.4 * (demo.j + demo.m);
  if (demo.mo && demo.m > 8) { demo.mo = 0; demo.tr = 1; }
  demo.wh += demo.v * tot(demo) * dt / 3600; demo.up += dt;
}

// what the page shows now
function view() {
  if (mode === 'demo') return { ...demo, up: Math.floor(demo.up), sim: true };
  const s = link.s; if (!s) return null;
  const real = !s.demo;   // ESP32 sends simulated currents until the sensors are fitted: hide them in Live
  return { ...s, v: real ? s.v : null, j: real ? s.j : null, m: real ? s.m : null, l: real ? s.l : null, T: real ? s.T : null, noSensors: !real };
}

// ---------- 3D ----------
const scene = createScene($('view'), {
  onReady: () => $('load').classList.add('gone'),
  onPick: (n) => select(n),
  onLid: (open) => { $('tLid').textContent = open ? 'Close lid' : 'Open lid'; }
});
$('hs').innerHTML = PARTS.map(p => `<button class="hs mono" data-n="${p.n}" aria-label="${p.t}">${p.n}</button>`).join('');
document.querySelectorAll('.hs').forEach(b => { scene.bindHotspot(+b.dataset.n, b); b.onclick = () => select(+b.dataset.n); });
$('view').addEventListener('pointerdown', () => $('hint').classList.add('gone'), { once: true });
$('tLid').onclick = () => scene.setLid(!scene.lidOpen());
$('tTop').onclick = () => { scene.setLid(true); scene.go('top'); };
$('tReset').onclick = () => { select(null); scene.setLid(false); scene.go('home'); };

function select(n, fromList) {
  sel = n;
  document.querySelectorAll('.hs').forEach(b => b.classList.toggle('sel', +b.dataset.n === n));
  if (n) { if (INSIDE.has(n)) scene.setLid(true); scene.go(n); }
  const p = PARTS.find(x => x.n === n);
  $('cap').hidden = !p;
  if (p) {
    $('cap').innerHTML = `<span class="no mono">${p.n}</span><div><b>${p.t}</b><p>${p.d}</p></div><button id="capMore">Details</button>`;
    $('capMore').onclick = () => $('card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  drawCard();
  if (fromList && innerWidth < 960) document.querySelector('.stage').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function drawCard() {
  const s = view();
  if (!sel) {
    $('card').innerHTML = `<h2>What’s inside</h2><ul class="list">${PARTS.map(p => `<li><button data-p="${p.n}"><span class="no mono">${p.n}</span><span>${p.t}</span><i>›</i></button></li>`).join('')}</ul>`;
  } else {
    const p = PARTS.find(x => x.n === sel);
    const lv = p.live && (s || p.n === 5) ? p.live(s || {}) : [];
    let leds = '';
    if (p.leds && s) {
      const blink = (s.es || s.tr) && (Date.now() / 250 | 0) % 2;
      const on = [mode === 'demo' || link.online, mode === 'demo' || link.online, s.mo || blink];
      leds = `<div class="leds">${['PWR', 'JETSON', 'MOTORS'].map((t, i) => `<span><i class="c${i}${on[i] ? ' lit' : ''}"></i>${t}</span>`).join('')}</div>`;
    }
    $('card').innerHTML = `<button class="back" id="back">‹ All parts</button><h2><span class="no mono">${p.n}</span>${p.t}</h2><p>${p.d}</p>${leds}` +
      (lv.length ? `<dl class="rows liv">${lv.map(([a, b]) => `<div><dt>${a}</dt><dd class="mono">${b}</dd></div>`).join('')}</dl>` : '') +
      `<dl class="rows">${p.k.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('')}</dl>`;
    $('back').onclick = () => select(null);
  }
  document.querySelectorAll('[data-p]').forEach(b => b.onclick = () => select(+b.dataset.p, true));
}

// ---------- readouts ----------
function render() {
  const s = view(), lv = mode === 'live';
  document.body.dataset.mode = mode;
  $('src').textContent = lv ? (link.online ? 'Live from the ESP32' : 'ESP32 offline') : 'Simulated';
  $('fV').textContent = s ? fmt(s.v, 2, 'V') : '—';
  $('fW').textContent = s ? fmt(s.v * tot(s), 1, 'W') : '—';
  $('fJ').textContent = s ? fmt(s.j, 2, 'A') : '—';
  $('fM').textContent = s ? fmt(s.m, 2, 'A') : '—';
  $('nosens').hidden = !(lv && s && s.noSensors);
  $('sM').textContent = s ? motTxt(s) : '—';
  $('sM').className = s ? (s.es ? 'stop' : s.tr ? 'amb' : s.mo ? 'go' : '') : '';
  $('sE').textContent = s ? (s.es ? 'STOP' : 'Run') : '—';
  $('sE').className = s ? (s.es ? 'stop' : 'go') : '';
  const can = !lv || link.online;
  $('bMot').textContent = s && s.mo ? 'Motors off' : 'Motors on';
  $('bMot').disabled = !s || !can || !!s.es;
  $('bStall').disabled = !s || !can || !s.mo;
  $('bStop').textContent = s && s.es ? 'Release E-STOP' : 'E-STOP';
  $('dot').className = link.online ? 'on' : '';
  const n = Object.values(link.seen).filter(t => Date.now() - t < 25000).length;
  $('watch').textContent = n ? `${n} watching` : '';
  // banner: a real E-STOP on the box shows in both modes
  const real = link.online && link.s && link.s.es;
  const b = s && s.es ? (lv || !real ? 'E-STOP pressed · motor power cut' : '') : s && s.tr ? 'Overcurrent trip · motor line switched off' : '';
  $('alert').textContent = real && !lv ? 'E-STOP pressed on the real box' : b;
  $('alert').className = (real || (s && s.es)) ? 'stop' : (s && s.tr ? 'amb' : '');
  if (s) scene.setState({ powered: mode === 'demo' || link.online, jet: true, motors: s.mo && !s.es && !s.tr, estop: !!s.es, trip: !!s.tr,
    iTot: s.v != null ? tot(s) : 1, iJet: s.j ?? 0.5, iMot: s.m ?? 0.5 });
  if (sel && ++tick % 5 === 0) drawCard();
}
let tick = 0;

// ---------- controls ----------
function send(c, v) {
  if (mode === 'demo') {
    if (c === 'mot') { if (!demo.es) { demo.mo = v; if (v) demo.tr = 0; } }
    if (c === 'stall' && demo.mo) demo.stall = performance.now() / 1000 + 0.3;
    if (c === 'stop') { demo.es = demo.es ? 0 : 1; if (demo.es) demo.mo = 0; }
    return;
  }
  if (!cli || !cli.connected) return;
  const id = Math.random().toString(36).slice(2, 9);
  link.pend[id] = Date.now();
  cli.publish(BASE + '/cmd', JSON.stringify(v == null ? { c, id } : { c, v, id }));
  $('ack').textContent = 'Sent to the ESP32…';
}
$('bMot').onclick = () => { const s = view(); if (s) send('mot', s.mo ? 0 : 1); };
$('bStall').onclick = () => send('stall');
$('bStop').onclick = () => send('stop');
document.querySelectorAll('.seg button').forEach(b => b.onclick = () => {
  mode = b.dataset.m; document.querySelectorAll('.seg button').forEach(x => x.classList.toggle('on', x === b));
  $('ack').textContent = ''; render(); if (sel) drawCard();
});

// ---------- ESP32 link (MQTT) ----------
const me = Math.random().toString(36).slice(2, 10);
let cli = null;
if (window.mqtt) {
  cli = mqtt.connect(BROKER, { clientId: 'web-' + me, reconnectPeriod: 2000, connectTimeout: 8000 });
  cli.on('connect', () => { cli.subscribe([BASE + '/state', BASE + '/online', BASE + '/w']); hello(); });
  cli.on('message', (t, p) => {
    const m = p.toString();
    if (t.endsWith('/online')) { link.online = m === '1'; return; }
    if (t.endsWith('/w')) { try { link.seen[JSON.parse(m).w] = Date.now(); } catch (e) {} return; }
    let s; try { s = JSON.parse(m); } catch (e) { return; }
    const was = link.s && link.s.es;
    link.s = s; link.t = Date.now(); link.online = true;
    if (link.pend[s.ack]) { link.ms = Date.now() - link.pend[s.ack]; delete link.pend[s.ack]; if (mode === 'live') $('ack').textContent = `ESP32 confirmed in ${link.ms} ms`; }
    if (s.es && !was && navigator.vibrate) navigator.vibrate(180);
  });
}
function hello() { if (cli && cli.connected) cli.publish(BASE + '/w', JSON.stringify({ w: me })); }
setInterval(hello, 10000);

let last = performance.now();
setInterval(() => {
  const now = performance.now(); demoTick((now - last) / 1000); last = now;
  if (link.online && Date.now() - link.t > 4000) link.online = false;
  render();
}, 100);
drawCard();
