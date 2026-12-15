import { createScene } from './scene.js?v=8';

const BASE = 'eama/pb7q3x', BROKER = 'wss://broker.hivemq.com:8884/mqtt';
const $ = (id) => document.getElementById(id);
const fmt = (x, d, u) => (x == null || isNaN(x)) ? '—' : `${Number(x).toFixed(d)} ${u}`;
const tot = (s) => (s.j ?? 0) + (s.m ?? 0) + (s.l ?? 0);
const W = (v, i) => (v == null || i == null) ? null : v * i;
const motTxt = (s) => s.es ? 'Off (E-STOP)' : s.tr ? 'Off (overload)' : s.mo ? 'On' : 'Off';
const upTxt = (u) => u == null ? '—' : u >= 3600 ? `${Math.floor(u / 3600)} h ${Math.floor(u % 3600 / 60)} min` : `${Math.floor(u / 60)} min ${u % 60} s`;

const PARTS = [
  { n: 1, t: 'Power in', d: '12 V from the wall adapter comes in here. This one cable powers the whole arm.',
    w: 'A 20 A fuse and two protection parts keep the board safe from a short circuit, a plug connected the wrong way round, or a voltage spike.',
    k: [['Main fuse', '20 A'], ['Wrong-way plug', 'blocked by a MOSFET'], ['Voltage spikes', 'clamped at 21 V'], ['Max load', '195 W (adapter: 252 W)']],
    live: (s) => [['Input voltage', fmt(s.v, 2, 'V')], ['Total power', fmt(W(s.v, tot(s)), 1, 'W')]] },
  { n: 2, t: 'Jetson line', d: 'Power for the Jetson, the computer that runs the camera and the AI.',
    w: 'It has its own fuse and current sensor, so a stuck motor can’t reset the computer.',
    k: [['Fuse', '5 A'], ['Current sensor', 'INA226'], ['Backup capacitor', '1000 µF']],
    live: (s) => [['Jetson current', fmt(s.j, 2, 'A')], ['Jetson power', fmt(W(s.v, s.j), 1, 'W')]] },
  { n: 3, t: 'Motor line', d: 'Power for the 4 servos and the stepper motor that move the arm.',
    w: 'The ESP32 can switch this line off instantly, and every motor port has its own resettable fuse.',
    k: [['Motor ports', '6, each with a resettable fuse'], ['Overload cut-off', 'above 8 A, within 40 ms'], ['Soft start', 'no current spike at switch-on']],
    live: (s) => [['Motor current', fmt(s.m, 2, 'A')], ['Motor line', motTxt(s)]] },
  { n: 4, t: 'E-STOP', d: 'The red emergency-stop button on the front of the box.',
    w: 'Pressing it cuts motor power in hardware in about 3 ms, with no software involved. The Jetson keeps running, so nothing has to reboot.',
    k: [['Reaction time', '≈ 3 ms'], ['Cut wire', 'also counts as a stop'], ['After release', 'motors stay off until turned on']],
    live: (s) => [['E-STOP', s.es ? 'Pressed' : 'Not pressed']] },
  { n: 5, t: 'ESP32', d: 'The small computer that runs the box.',
    w: 'It checks both current sensors every 20 ms, switches the motors off on an overload, and sends the data to this page over Wi-Fi.',
    k: [['Sensors', '2 × INA226'], ['Links', 'Wi-Fi to this page, UART to the Jetson'], ['Its own power', '5 V from a small switching regulator']],
    live: () => mode === 'demo' ? [['Data', 'simulated (Demo mode)']] :
      [['Real ESP32', link.online ? 'Online' : 'Offline'], ['Running for', upTxt(link.s?.up)], ['Wi-Fi signal', link.s ? `${link.s.rs} dBm` : '—'], ['Reply time', link.ms ? `${link.ms} ms` : '—']] },
  { n: 6, t: 'Status lights', d: 'Three lights on the front: PWR, JETSON and MOTORS.',
    w: 'They show the state of the box at a glance. MOTORS blinks after an overload or an E-STOP.',
    k: [['PWR (green)', 'the box has power'], ['JETSON (yellow)', 'the Jetson line is on'], ['MOTORS (red)', 'the motor line is on']], leds: true },
  { n: 7, t: 'Temperature', d: 'A small sensor (thermistor) measures how warm the board gets.',
    w: 'The power switches warm up under load, so the ESP32 keeps an eye on the temperature.',
    k: [['Sensor', '10 kΩ NTC thermistor'], ['Range', '0–80 °C']], live: (s) => [['Board temperature', fmt(s.T, 1, '°C')]] },
  { n: 8, t: 'Ports', d: 'Where the cables plug in.',
    w: 'Only one cable comes from the wall. The motors, the Jetson and the motor controller plug into the sides.',
    k: [['Back', '12 V in, USB-C'], ['Right', '4 servos, servo bus, stepper, Teensy (motor controller)'], ['Left', 'Jetson power, Jetson data (UART)'], ['Front', 'E-STOP, status lights']] }
];
const INSIDE = new Set([1, 2, 3, 5, 7]);
const STEPS = ['1', '2', '3', '4', '5', '6', '7', '8', 'try'];

// ---------- state ----------
let mode = 'demo', sel = null, page = '', prev = null, event = null;
const demo = { v: 12.07, j: 2.7, m: 0.4, l: 0.22, wh: 0, T: 31, mo: 1, tr: 0, es: 0, up: 0, stall: 0 };
const link = { online: false, s: null, t: 0, ms: 0, seen: {}, pend: {} };

function demoTick(dt) {
  const t = performance.now() / 1000, ph = t % 7, mv = ph < 2.5 ? Math.sin(ph / 2.5 * Math.PI) : 0;
  const run = demo.mo && !demo.tr && !demo.es, n = (a) => a * (Math.random() * 2 - 1);
  demo.j = 2.55 + 0.25 * Math.sin(t * 0.7) + n(0.05);
  demo.m = run ? (demo.stall > t ? 10.8 : 0.4 + 4.1 * mv + n(0.06)) : 0;
  demo.l = 0.22 + n(0.01);
  demo.v = 12.1 - 0.012 * (demo.j + demo.m + demo.l) + n(0.005);
  demo.T = 30 + 0.4 * (demo.j + demo.m);
  if (demo.mo && demo.m > 8) { demo.mo = 0; demo.tr = 1; }
  demo.wh += demo.v * tot(demo) * dt / 3600; demo.up += dt;
}

// what the page shows now
function view() {
  if (mode === 'demo') return { ...demo, up: Math.floor(demo.up) };
  const s = link.s; if (!s || !link.online) return null;
  // no sensors until the board is soldered: Live shows what is really measured, which is nothing yet
  if (s.demo) return { ...s, v: 0, j: 0, m: 0, l: 0, wh: 0, T: null, noSensors: true };
  return s;
}

// ---------- 3D ----------
const scene = createScene($('view'), {
  onReady: () => $('load').classList.add('gone'),
  onPick: (n) => go(String(n)),
  onLid: (open) => { $('tLid').textContent = open ? 'Close lid' : 'Open lid'; }
});
$('hs').innerHTML = PARTS.map(p => `<button class="hs mono" data-n="${p.n}" aria-label="${p.t}">${p.n}</button>`).join('');
document.querySelectorAll('.hs').forEach(b => { scene.bindHotspot(+b.dataset.n, b); b.onclick = () => go(b.dataset.n); });
$('view').addEventListener('pointerdown', () => $('hint').classList.add('gone'), { once: true });
$('tLid').onclick = () => scene.setLid(!scene.lidOpen());
$('tTop').onclick = () => { scene.spin(false); scene.setLid(true); scene.go('top'); };
$('tReset').onclick = () => camFor(page);
let armOn = false;
$('tArm').onclick = () => { armOn = !armOn; scene.spin(false); scene.arm(armOn); if (armOn) scene.setLid(false); scene.go(armOn ? 'arm' : (sel || (page === 'try' ? 'act' : 'home'))); $('tArm').textContent = armOn ? 'Close-up' : 'Whole arm'; };
scene.bindTag($('tag'));
$('tag').onclick = () => { armOn = false; scene.spin(false); scene.arm(false); scene.go('home'); $('tArm').textContent = 'Whole arm'; };

// ---------- pages (the URL hash keeps the phone's back gesture working) ----------
function go(h) { if (location.hash.slice(1) === h) route(); else location.hash = h; }
window.addEventListener('hashchange', route);
function bindGo(root) { root.querySelectorAll('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go)); }

function camFor(h) {
  if (/^[1-8]$/.test(h)) { scene.spin(false); scene.setLid(INSIDE.has(+h)); scene.go(+h); }
  else if (h === 'try') { scene.spin(false); scene.setLid(true); scene.go('act'); }
  else { scene.setLid(false); scene.arm(true); armOn = true; scene.go('arm'); scene.spin(true); }
  if (h !== '') { scene.arm(false); armOn = false; }
  $('tArm').textContent = armOn ? 'Close-up' : 'Whole arm';
}

function route() {
  const h = location.hash.slice(1);
  page = /^[1-8]$/.test(h) || h === 'try' ? h : '';
  if (page) $('hint').classList.add('gone');
  sel = /^[1-8]$/.test(page) ? +page : null;
  document.querySelectorAll('.hs').forEach(b => b.classList.toggle('sel', +b.dataset.n === sel));
  camFor(page);
  const el = $('panel');
  el.innerHTML = page === '' ? homeHTML() : page === 'try' ? tryHTML() : partHTML(PARTS[sel - 1]);
  bindGo(el);
  if (page === 'try') bindTry();
  document.body.classList.toggle('trying', page === 'try');
  stepper();
  render(true);
  if (innerWidth < 960) window.scrollTo({ top: 0 }); else $('side').scrollTop = 0;
}

function modeLine() {
  if (mode === 'demo') return 'You are in <b>Demo</b> mode: the numbers are simulated, so you can press anything. Switch to <b>Live</b> (top right) to connect to the real ESP32 on the table.';
  return link.online ? 'You are in <b>Live</b> mode, connected to the real ESP32 on the table.' : 'You are in <b>Live</b> mode, but the real ESP32 is offline right now.';
}

function homeHTML() {
  return `<p class="eyebrow">GWU capstone · Power subsystem</p>
  <h1>What does this box do?</h1>
  <p class="lead">Our team is building a monitor arm that moves the screen to fit your posture. This box sits at the base of the arm and powers all of it from one wall plug. It splits the power between the Jetson computer and the motors, measures the current on each line, and stops the motors instantly when the red E-STOP is pressed.</p>
  <div class="cta"><button class="primary" data-go="1">Take the tour<small>8 short stops, about 2 minutes</small></button><button class="ghost" data-go="try">Skip to the buttons</button></div>
  <h2 class="sub">Or tap any part</h2>
  <ul class="list">${PARTS.map(p => `<li><button data-go="${p.n}"><span class="no mono">${p.n}</span><span class="lt"><b>${p.t}</b><small>${p.d}</small></span><i>›</i></button></li>`).join('')}</ul>
  <p class="note" id="modeLine">${modeLine()}</p>`;
}

function partHTML(p) {
  return `<div class="crumbs"><button data-go="">‹ All parts</button><span>Stop ${p.n} of 8</span></div>
  <h2 class="pt"><span class="no mono">${p.n}</span>${p.t}</h2>
  <p class="what">${p.d}</p>
  <div class="why"><b>Why it matters</b><p>${p.w}</p></div>
  <div id="live"></div>
  <h3 class="sh">Specs</h3>
  <dl class="rows">${p.k.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('')}</dl>`;
}

function tryHTML() {
  return `<div class="crumbs"><button data-go="">‹ All parts</button><span>Try it</span></div>
  <h2 class="pt">Try it yourself</h2>
  <p class="what" id="tryMode"></p>
  <div class="figs figs4">
    <div class="fig"><small>Input</small><b class="mono" id="fV">—</b></div>
    <div class="fig"><small>Power</small><b class="mono" id="fW">—</b></div>
    <div class="fig"><small>Jetson</small><b class="mono" id="fJ">—</b></div>
    <div class="fig"><small>Motors</small><b class="mono" id="fM">—</b></div>
  </div>
  <p class="note" id="nosens" hidden>The board is not soldered yet, so there are no sensors and the readings are 0. The connection, the motor switch and the E-STOP are real.</p>
  <div class="acts">
    <div class="act"><button id="bMot">Motors off</button><p id="tMot">Switches the motor line, like the ESP32 does when the arm is idle.</p></div>
    <div class="act"><button id="bStall">Stall test</button><p>Pretends a motor got stuck. Watch the box protect itself.</p></div>
    <div class="act" id="aStop"><button id="bStop">E-STOP</button><p>Same as pressing the red button on the box.</p></div>
  </div>
  <button class="ghost" id="toDemo" hidden>Switch to Demo</button>
  <div id="log" class="log" hidden></div>
  <p class="note" id="bootHint">The E-STOP on the real board is the <b>BOOT</b> button of the ESP32. Press it and watch this page.</p>
  <div class="foot"><span id="ack"></span><span id="watch"></span></div>`;
}

function bindTry() {
  $('bMot').onclick = () => { const s = view(); if (s) send('mot', s.mo ? 0 : 1); };
  $('bStall').onclick = () => send('stall');
  $('bStop').onclick = () => send('stop');
  $('toDemo').onclick = () => setMode('demo');
  drawLog();
}

function stepper() {
  const i = STEPS.indexOf(page), nav = $('stepper');
  nav.hidden = i < 0; document.body.classList.toggle('touring', i >= 0);
  if (i < 0) return;
  const back = i === 0 ? '' : STEPS[i - 1], next = i < STEPS.length - 1 ? STEPS[i + 1] : '';
  $('sBack').onclick = () => go(back);
  $('sNext').onclick = () => go(next);
  $('sNext').innerHTML = i < 7 ? `Next<small>${PARTS[i + 1].t}</small>` : i === 7 ? 'Next<small>Try it yourself</small>' : 'Done<small>Back to the start</small>';
  $('sPos').textContent = i < 8 ? `${i + 1} / 8` : 'Try it';
  $('sBar').style.width = `${(i + 1) / STEPS.length * 100}%`;
}

// ---------- explanations: built from what changed, so they also cover a press of the real BOOT button ----------
const TEXT = {
  stop: ['E-STOP pressed', ['Motor power was cut in hardware in about 3 ms, with no software involved.', 'The Jetson keeps running, so nothing has to reboot.', 'The MOTORS light blinks until the E-STOP is released.']],
  release: ['E-STOP released', ['The button is out again.', 'For safety, the motors stay off until someone turns them back on.']],
  trip: ['Overload: the box protected the motors', ['A motor “got stuck” and its current jumped above 8 A.', 'The ESP32 saw this twice in a row (40 ms) and switched the motor line off.', 'The MOTORS light blinks. Press “Reset + motors on” to continue.']],
  off: ['Motors off', ['The ESP32 switched the motor line off, so the motor current drops to 0 A.', 'The MOTORS light is off. The Jetson keeps running.']],
  on: ['Motors on', ['The motor line is back on, with a soft start so there is no current spike.', 'The MOTORS light is on again.']],
  reset: ['Overload cleared', ['The motor line is back on and the MOTORS light stops blinking.']]
};
function watchState(s) {
  if (!s) { prev = null; return; }
  const p = prev; prev = { mo: !!s.mo, tr: !!s.tr, es: !!s.es };
  if (!p) return;
  let k = null;
  if (!p.es && prev.es) k = 'stop'; else if (p.es && !prev.es) k = 'release';
  else if (!p.tr && prev.tr) k = 'trip';
  else if (p.mo && !prev.mo) k = 'off';
  else if (!p.mo && prev.mo) k = p.tr ? 'reset' : 'on';
  if (!k) return;
  event = { k, src: mode, t: Date.now() };
  if ((k === 'stop' || k === 'trip') && navigator.vibrate) navigator.vibrate(160);
  if (page === 'try') { scene.setLid(true); scene.go('act'); }
  drawLog();
}
function drawLog() {
  const el = $('log'); if (!el) return;
  if (!event || event.src !== mode) { el.hidden = true; return; }
  const [title, steps] = TEXT[event.k];
  el.hidden = false;
  el.className = 'log ' + (event.k === 'stop' || event.k === 'trip' ? 'bad' : 'ok');
  el.innerHTML = `<b>What happened: ${title}</b><ol>${steps.map((x, i) => `<li style="animation-delay:${i * 0.35}s">${x}</li>`).join('')}</ol>`;
}

// ---------- readouts ----------
const setTxt = (id, t, cls) => { const e = $(id); if (!e) return; if (e.textContent !== t) e.textContent = t; if (cls !== undefined) e.className = cls; };
function render(force) {
  const s = view(), lv = mode === 'live';
  document.body.dataset.mode = mode;
  watchState(s);
  $('dot').className = link.online ? 'on' : '';
  // banner: a real E-STOP on the box shows in both modes
  const real = link.online && link.s && link.s.es;
  const msg = s && s.es ? 'E-STOP pressed · motor power cut' : s && s.tr ? 'Overload · motor line switched off' : real ? 'E-STOP pressed on the real box' : '';
  setTxt('alert', msg, (s && s.es) || real ? 'stop' : s && s.tr ? 'amb' : '');
  scene.setState(s ? { powered: true, jet: true, motors: s.mo && !s.es && !s.tr, estop: !!s.es, trip: !!s.tr, iTot: s.v != null ? tot(s) : 1, iJet: s.j ?? 0.5, iMot: s.m ?? 0.5 }
                   : { powered: false, jet: false, motors: false, estop: false, trip: false, iTot: 0, iJet: 0, iMot: 0 });
  if (page === '' && $('modeLine')) { const t = modeLine(); if ($('modeLine').innerHTML !== t) $('modeLine').innerHTML = t; }
  if (sel && (force || ++tick % 5 === 0)) drawLive(s);
  if (page === 'try') drawTry(s, lv);
}
let tick = 0;

function drawLive(s) {
  const p = PARTS[sel - 1], el = $('live'); if (!el) return;
  let h = '';
  if (p.leds) {
    const blink = s && (s.es || s.tr) && (Date.now() / 250 | 0) % 2;
    const on = [!!s, !!s, s && (s.mo || blink)];
    h += `<div class="leds">${['PWR', 'JETSON', 'MOTORS'].map((t, i) => `<span><i class="c${i}${on[i] ? ' lit' : ''}"></i>${t}</span>`).join('')}</div>`;
  }
  const rows = p.live ? p.live(s || {}) : [];
  if (rows.length) h += `<h3 class="sh">Right now <small>${mode === 'demo' ? 'simulated' : !link.online ? 'ESP32 offline' : s && s.noSensors ? 'from the real ESP32, no sensors yet' : 'from the real ESP32'}</small></h3><dl class="rows liv">${rows.map(([a, b]) => `<div><dt>${a}</dt><dd class="mono">${b}</dd></div>`).join('')}</dl>`;
  if (el.innerHTML !== h) el.innerHTML = h;
}

function drawTry(s, lv) {
  const t = lv ? (link.online ? 'Live: these buttons control the real ESP32 on the table.' : 'The real ESP32 is offline right now, so there is nothing to control. Switch to Demo to try the buttons.')
               : 'Demo mode: the numbers are simulated, so you can press anything.';
  setTxt('tryMode', t);
  $('toDemo').hidden = !(lv && !link.online);
  setTxt('fV', s ? fmt(s.v, 2, 'V') : '—'); setTxt('fW', s ? fmt(W(s.v, tot(s)), 1, 'W') : '—');
  setTxt('fJ', s ? fmt(s.j, 2, 'A') : '—'); setTxt('fM', s ? fmt(s.m, 2, 'A') : '—');
  $('nosens').hidden = !(lv && s && s.noSensors);
  const can = !!s;
  $('bMot').textContent = !s ? 'Motors on' : s.tr ? 'Reset + motors on' : s.mo ? 'Motors off' : 'Motors on';
  $('bMot').disabled = !can || !!s.es;
  setTxt('tMot', s && s.es ? 'Release the E-STOP first.' : s && s.tr ? 'Clears the overload and turns the motors back on.' : 'Switches the motor line, like the ESP32 does when the arm is idle.');
  $('bStall').disabled = !can || !s.mo;
  $('bStop').textContent = s && s.es ? 'Release E-STOP' : 'E-STOP';
  $('bStop').classList.toggle('held', !!(s && s.es));
  const n = Object.values(link.seen).filter(x => Date.now() - x < 25000).length;
  setTxt('watch', lv && n ? `${n} watching now` : '');
}

// ---------- controls ----------
function send(c, v) {
  if (mode === 'demo') {
    if (c === 'mot') { if (!demo.es) { demo.mo = v; if (v) demo.tr = 0; } }
    if (c === 'stall' && demo.mo) demo.stall = performance.now() / 1000 + 0.3;
    if (c === 'stop') { demo.es = demo.es ? 0 : 1; if (demo.es) demo.mo = 0; }
    render(); return;
  }
  if (!cli || !cli.connected) return;
  const id = Math.random().toString(36).slice(2, 9);
  link.pend[id] = Date.now();
  cli.publish(BASE + '/cmd', JSON.stringify(v == null ? { c, id } : { c, v, id }));
  setTxt('ack', 'Sent to the ESP32…');
}
function setMode(m) {
  mode = m; prev = null;
  document.querySelectorAll('.seg button').forEach(x => x.classList.toggle('on', x.dataset.m === m));
  setTxt('ack', ''); drawLog(); render(true);
}
document.querySelectorAll('.seg button').forEach(b => b.onclick = () => setMode(b.dataset.m));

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
    link.s = s; link.t = Date.now(); link.online = true;
    if (link.pend[s.ack]) { link.ms = Date.now() - link.pend[s.ack]; delete link.pend[s.ack]; if (mode === 'live') setTxt('ack', `ESP32 confirmed in ${link.ms} ms`); }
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
route();
