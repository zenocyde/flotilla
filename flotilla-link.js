/* Flotilla Link: the companion's side of the wire to an FM-1 running Flotilla.
 * Copyright 2026. SPDX-License-Identifier: GPL-3.0-only
 *
 *   const fl = new FlotillaLink();
 *   fl.on('state', s => ...)                 linked / lost: {linked, port, version}
 *   fl.on('knob', k => ...)                  a knob moved, here or there: {id:'BASS.TONE', value, label}
 *   fl.on('change', c => ...)                anything else: {name:'play'|'rec'|'bass'|'chord'|'step'|..., value, label}
 *   fl.on('note', n => ...)                  a key on the FM-1: {on, key, velocity, track (0: the left hand)}
 *   fl.on('clock', c => ...)                 the FM-1's own clock: {type:'start'|'tick'|'stop', time, bpm}
 *   await fl.connect();
 *   fl.live('FILTER', -8);                   a live knob, -16 .. 16, 0 off (its moves come as change 'live')
 *   fl.knob('BASS.TONE', 80); fl.preset('NEON RUNNER'); fl.play(); fl.drop(1); fl.track(3, {voice:'KIT 909', level:70, bars:2});
 *   fl.on('samples', s => ...)               your own samples on the FM-1: {full:[false,true,..], seconds:[0,2.8,..], free, room}
 *   await fl.sendSample(2, FlotillaLink.encode(audio, rate), {progress: p => ...}) .. await fl.deleteSample(2 or 'all')
 *   fl.clock.start(122) .. fl.clock.tempo(124) .. fl.clock.stop()      the FM-1 follows, and joins in on the beat
 * Everything is plain MIDI; README.md has the table. */
/* (trimmed for the deck: only what the sample transfer reads; the full tables are in the firmware's link/flotilla-link.js) */
const GM_TABLES = {version:14,
wings:["AUTO","SILVER","GUNMETAL","STEEL","CHROME","WHITE","BLACK","GOLD","BRASS","COPPER","BRONZE","ROSE GOLD","TITANIUM","RED","ORANGE","YELLOW","GREEN","TEAL","BLUE","NAVY","PURPLE","PINK","BROWN","MINT"],
step:[7,8,8,9,10,11,12,14,15,17,18,20,22,24,27,29,32,35,39,43,47,52,57,63,69,76,83,92,101,111,122,134,148,163,179,197,216,238,262,288,317,348,383,422,464,510,561,617,679,747,822,904,994,1094,1203,1323,1456,1601,1761,1938,2131,2345,2579,2837,3121,3433,3776,4153,4569,5026,5528,6081,6689,7358,8094,8903,9794,10773,11850,13035,14339,15773,17350,19085,20993,23093,25402,27942,30736],
knobs:[]};
class FlotillaLink {
  constructor() {
    this.t = GM_TABLES; this.linked = false; this.version = 0; this.h = {}; this.knobs = {}; this.state = {}; this.preset_ = -1; this.out = this.in = null;
    this.byCC = {}; this.byId = {}; for (const k of this.t.knobs) { this.byCC[k.cc] = k; this.byId[k.id] = k; }
    for (const [a, b] of [['AIR.COMP', 'BUILD.RHYTHM'], ['ARP.ASCEND', 'ARP.SOUND'], ['VOCALS.VOX', 'SIGNALS.VOX'], ['RADIO.STATION', 'SIGNALS.STATION']]) this.byId[a] = this.byId[b];      /* (other names for the same knobs) */
    this.caps = 0; this.user = { full: [false, false, false, false], seconds: [0, 0, 0, 0], free: 0, room: 0 };
    this.clock = new FlotillaClock(this);
  }
  on(name, fn) { (this.h[name] ||= []).push(fn); return this; }
  emit(name, v) { for (const f of this.h[name] || []) f(v); }
  /* fm1-dock shows itself as "Felucca", another firmware's name, and Windows may rename it: so names only say who is asked
   * first, and the port is the one where Flotilla answers */
  static likely(p) { const n = (p.name || '') + ' ' + (p.manufacturer || ''); return /felucca|fm1-dock|fm-?1|m-?vave/i.test(n) ? 2 : /gs wavetable|microsoft|midi through|virtual|\biac\b|loopmidi|network|session/i.test(n) ? 0 : 1; }
  /* access: a MIDIAccess, if the app has one already. True once linked; it goes on listening for one plugged in later */
  async connect(access) {
    if (!access) { if (!navigator.requestMIDIAccess) throw new Error('This browser has no MIDI. Use Chrome or Edge.'); try { access = await navigator.requestMIDIAccess({ sysex: true }); } catch (e) { access = await navigator.requestMIDIAccess(); } }
    this.access = access; access.onstatechange = () => { clearTimeout(this.later); this.later = setTimeout(() => this.find(), 300); }; return this.find();
  }
  ports(m) { return [...m.values()].filter(p => p.state !== 'disconnected'); }
  async find() {
    if (this.finding) return this.finding;
    return this.finding = this.find_().finally(() => { this.finding = null; });
  }
  async find_() {
    const outs = this.ports(this.access.outputs), ins = this.ports(this.access.inputs);
    if (this.linked) {
      if (outs.some(o => o.id === this.out.id) && ins.some(i => i.id === this.in.id)) return true;
      this.linked = false; this.clock.halt(); this.emit('state', { linked: false });
    }
    let got = null; for (const i of ins) i.onmidimessage = e => { if (!got && e.data[0] === 0xBF && e.data[1] === 80) got = i; if (got === i) this.hear(e.data, e.timeStamp); };
    for (const o of outs.filter(FlotillaLink.likely).sort((a, b) => FlotillaLink.likely(b) - FlotillaLink.likely(a))) {
      this.out = o; this.hello();
      for (let t = 0; t < 40 && !got; t++) await new Promise(r => setTimeout(r, 10));
      if (got) { this.in = got; for (const i of ins) if (i !== got) i.onmidimessage = null; return true; }
    }
    this.out = this.in = null; for (const i of ins) i.onmidimessage = null;
    return false;
  }
  hello() { this.send([0xBF, 80, 1]); }
  close() { this.clock.halt(); this.send([0xBF, 80, 0]); this.linked = false; this.emit('state', { linked: false }); }
  send(m, at) { if (this.out) this.out.send(m, at); }
  /* ---- to the FM-1 ---- */
  knob(id, v) {
    const k = this.byId[id]; if (!k) throw new Error('No knob ' + id);
    if (typeof v === 'string') v = k.lo + k.names.indexOf(v);
    v = Math.max(k.lo, Math.min(k.hi, Math.round(v)));
    if (id === 'BASS.FEEL' && this.version >= 8) { this.link(101, v >> 7); this.link(100, v); this.knobs[id] = v; return; }      /* (more grooves than a CC has steps) */
    if (k.raw) { this.send([0xB0, k.cc, v]); this.knobs[id] = v; return; }
    this.send([0xB0, k.cc, Math.floor(((v - k.lo) * 127 + Math.floor((k.hi - k.lo) / 2)) / (k.hi - k.lo))]);
    this.knobs[id] = v;
  }
  live(i, v) { const n = ['FILTER', 'ENERGY', 'STUTTER', 'XFADE'], k = typeof i === 'string' ? n.indexOf(i) : i; if (k >= 0 && k < 4 && this.version >= 11) { v = Math.max(-16, Math.min(16, v | 0)); this.state.live = this.state.live || [0, 0, 0, 0]; this.state.live[k] = v; this.send([0xB0, 14 + k, Math.min(127, 64 + v * 4)]); } }      /* a live knob, -16 .. 16, 0 off */
  preset(p) { const i = typeof p === 'string' ? this.t.presets.indexOf(p) : p; if (i >= 0 && i < this.t.presets.length) { this.preset_ = i; if (this.version >= 8) this.send([0xB0, 0, i >> 7]); this.send([0xC0, i & 127]); } }
  link(cc, v) { this.send([0xBF, cc, v & 127]); }
  index(list, v) { const i = typeof v === 'string' ? list.indexOf(v) : v; if (!(i >= 0 && i < list.length)) throw new Error('Not in the list: ' + v); return i; }
  play() { this.link(81, 1); } stop() { this.link(81, 0); }
  drop(n) { this.link(82, n); }                       /* 0: back; 1: build; 2: ready, it drops at the next bar */
  record(on) { this.link(83, on ? 1 : 0); }
  bass(v) { this.link(85, this.index(this.t.bass, v)); }
  voice(v) { this.link(86, this.index(this.t.voices, v)); }
  chain(v) { this.link(87, this.index(this.t.chains, v)); }
  style(v) { this.link(88, this.index(this.t.styles, v)); }
  color(v) { this.link(79, this.index(this.t.colors, v)); }          /* the screen's colours */
  wing(v) { this.link(78, this.index(this.t.wings, v)); }             /* the wings' (link 13) */
  mutes(mask) { this.link(89, mask & 63); }           /* bit 0: track 1 */
  page(v) { const i = this.t.pageIds.indexOf(v); this.link(94, i >= 0 ? i : this.index(this.t.pages, v)); }
  follow(on) { this.link(93, on ? 1 : 0); }           /* does it follow our clock */
  wipe(track) { this.link(97, track === 'all' ? 7 : track); }
  save() { this.link(98, 1); } reset() { this.link(99, 1); }
  track(n, o) { if (o.voice != null) this.link(101 + n, this.index(this.t.voices, o.voice)); if (o.level != null) this.link(107 + n, o.level); if (o.bars != null) this.link(113 + n, Math.log2(o.bars)); }
  /* track 0: the left hand (keys under 65) and whichever track is in hand; 1..6: that track's voice, whatever is in hand */
  note(track, key, velocity, at) { this.send([(velocity ? 0x90 : 0x80) | track, key, velocity || 0], at); }
  pressure(v) { this.send([0xD0, v]); }
  panic() { this.send([0xB0, 123, 0]); }
  /* ---- from it ---- */
  hear(d, time) {
    if (d[0] === 0xF0) { if (this.sx) this.sx(d); return; }
    const st = d[0], t = this.t;
    if (st >= 0xF8) { this.clock.hear(st, time); return; }
    if (st === 0xB0 && d[1] === 0) { this.bank = d[2]; return; }
    if (st === 0xC0) { const p = d[1] + 128 * (this.bank || 0); this.preset_ = p; this.emit('change', { name: 'preset', value: p, label: t.presets[p] }); return; }
    if ((st & 0xE0) === 0x80) { this.emit('note', { on: (st & 0xF0) === 0x90 && d[2] > 0, track: st & 15, key: d[1], velocity: d[2] }); return; }
    if (st === 0xB0) {
      if (d[1] >= 14 && d[1] < 18) { const i = d[1] - 14, v = Math.round((d[2] - 64) / 4); this.state.live = this.state.live || [0, 0, 0, 0]; this.state.live[i] = v; this.emit('change', { name: 'live', value: v, label: ['FILTER', 'ENERGY', 'STUTTER', 'XFADE'][i] }); return; }
      const k = this.byCC[d[1]]; if (!k || (k.id === 'BASS.FEEL' && this.version >= 8)) return;       /* (it says that one exactly, below) */
      const v = k.raw ? d[2] : k.lo + Math.floor((d[2] * (k.hi - k.lo) + 63) / 127); this.knobs[k.id] = v;
      this.emit('knob', { id: k.id, value: v, label: k.names ? k.names[v - k.lo] : String(v) }); return;
    }
    if (st !== 0xBF) return;
    const c = d[1], v = d[2], S = (name, label) => { this.state[name] = v; this.emit('change', { name, value: v, label: label ?? String(v) }); };
    if (c === 80) { this.version = v; this.linked = true; this.emit('state', { linked: true, version: v, port: this.out && this.out.name }); return; }
    if (c === 64) { this.caps = v; this.emit('change', { name: 'caps', value: v, label: String(v) }); return; }
    if (c === 78) return S('wing', t.wings[v]);
    if (c >= 72 && c < 78) {
      if (c === 72) this.user.full = [0, 1, 2, 3].map(i => !!(v >> i & 1)); else if (c < 77) this.user.seconds[c - 73] = v / 25; else { this.user.free = v; this.user.room = v * FlotillaLink.BANK; this.emit('samples', this.user); }
      return;
    }
    if (c >= 66 && c < 72) { if (this.ans) this.ans(c, v); return; }
    if (c === 79) return S('color', t.colors[v]);
    if (c === 100 || c === 101) {
      this.feel = c === 100 ? [v, (this.feel || [])[1]] : [(this.feel || [])[0], v]; const [lo, hi] = this.feel;
      if (lo != null && hi != null) { const g = lo + 128 * hi; this.knobs['BASS.FEEL'] = g; this.emit('knob', { id: 'BASS.FEEL', value: g, label: t.grooves[g] }); }
      return;
    }
    if (c >= 114 && c < 120) return S('bars' + (c - 113), 2 ** v + ' BARS'); if (c >= 108 && c < 114) return S('level' + (c - 107)); if (c >= 102 && c < 108) return S('voice' + (c - 101), t.voices[v]);
    const N = { 81: ['play'], 82: ['drop', ['', 'BUILD', 'READY'][v]], 83: ['rec'], 84: ['notes'], 85: ['bass', t.bass[v]], 86: ['voice', t.voices[v]], 87: ['chain', t.chains[v]], 88: ['style', t.styles[v]], 89: ['mutes'],
      90: ['root', ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][v % 12]], 91: ['chord', t.chords[v]], 92: ['step'], 93: ['follows'], 94: ['page', t.pages[v]], 95: ['volume'], 96: ['part', ['MAIN', 'VERSE', 'LIFT', 'SWITCH', 'HALF', 'BREATHE'][v]] }[c];
    if (N) S(N[0], N[1]);
  }
  /* ---- your own samples (link 13) ----
   * encode: a recording (mono, -1..1) as the FM-1 keeps it: 4 bits a sample in blocks of 128, at most 30976 samples: 2.8 s at 11025 a second,
   * 4.2 s at 7350. want: samples a second (7350 to 22050); too long for that, it is taken lower, then cut */
  static encode(x, rate, want = 11025) {
    const MAX = FlotillaLink.MAX; let hz = Math.max(7350, Math.min(22050, Math.round(want)));
    if (x.length / rate * hz > MAX) hz = Math.max(7350, Math.floor(MAX * rate / x.length));
    const q = rate / hz, n = Math.max(128, Math.min(MAX, Math.floor(x.length / q))), y = new Float64Array(n), h = Math.max(1, q);
    let top = 0; for (let i = 0; i < n; i++) { const c = i * q; let s = 0, w = 0; for (let k = Math.ceil(c - 4 * h); k <= c + 4 * h; k++) if (k >= 0 && k < x.length) { const u = (k - c) / h, g = (u ? Math.sin(Math.PI * u) / (Math.PI * u) : 1) * (.5 + .5 * Math.cos(Math.PI * u / 4)); s += x[k] * g; w += g; } y[i] = w ? s / w : 0; top = Math.max(top, Math.abs(y[i])); }
    const g = top > 0 ? .89 * 32767 / top : 0; for (let i = 0; i < n; i++) y[i] = Math.round(y[i] * g * Math.min(1, i / 40, (n - 1 - i) / 80));
    const nb = Math.ceil(n / 128), out = new Uint8Array(16 + nb * 67), dv = new DataView(out.buffer), T = FlotillaLink.STEP; let ix = 0;
    for (let b = 0; b < nb; b++) {
      const at = 16 + b * 67; let v = b * 128 < n ? y[b * 128] : 0; dv.setInt16(at, v, true); out[at + 2] = ix;
      for (let i = 1; i < 128; i++) {
        const w = b * 128 + i < n ? y[b * 128 + i] : 0, st = T[ix], d = w - v, m = Math.min(7, Math.floor(Math.abs(d) * 4 / st)), c = m | (d < 0 ? 8 : 0), e = (2 * m + 1) * st >> 3;
        v = Math.max(-32768, Math.min(32767, v + (d < 0 ? -e : e))); ix = Math.max(0, Math.min(88, ix + (m < 4 ? -1 : (m - 3) * 2)));
        out[at + 3 + (i - 1 >> 1)] |= i & 1 ? c : c << 4;
      }
    }
    out.set([70, 85, 83, 49]); dv.setUint32(4, n, true); dv.setUint16(8, hz, true); dv.setUint32(12, FlotillaLink.crc(out, 16), true); return out;
  }
  static crc(a, from = 0) { let c = ~0; for (let i = from; i < a.length; i++) { c ^= a[i]; for (let k = 0; k < 8; k++) c = c >>> 1 ^ (0xEDB88320 & -(c & 1)); } return ~c >>> 0; }
  static frame(cmd, seq, p) {                          /* fm1-dock's: F0 7D 48 42 cmd seq, seven bits a byte of (what is said, its CRC-32), F7 */
    const b = new Uint8Array(p.length + 4), o = [0xF0, 0x7D, 0x48, 0x42, cmd, seq & 127]; b.set(p); new DataView(b.buffer).setUint32(p.length, FlotillaLink.crc(p), true);
    let acc = 0, nb = 0; for (const v of b) { acc |= v << nb; nb += 8; while (nb >= 7) { o.push(acc & 127); acc >>>= 7; nb -= 7; } } if (nb) o.push(acc & 127); o.push(0xF7); return o;
  }
  static unframe(d) { const o = []; let acc = 0, nb = 0; for (let i = 6; i < d.length - 1; i++) { acc |= d[i] << nb; nb += 7; if (nb >= 8) { o.push(acc & 255); acc >>>= 8; nb -= 8; } } return o; }
  async ask(p, wait = 700, tries = 5) {                 /* a frame to Flotilla, and its answer: 0 taken, or why not (ERR); said again when nothing, or something damaged, comes back */
    for (let t = 0; t < tries; t++) {
      const seq = this.seq = (this.seq || 0) + 1 & 127;
      const r = await new Promise(ok => { const id = setTimeout(() => { this.sx = null; ok(null); }, wait); this.sx = d => { if (d[1] === 0x7D && d[2] === 0x48 && d[3] === 0x42 && d[5] === seq) { clearTimeout(id); this.sx = null; ok(FlotillaLink.unframe(d)); } }; this.send(FlotillaLink.frame(0x23, seq, p)); });
      if (r && r[0] === 0) return 0; if (r && r[0] === 11) return r[1] || 1; if (r && r[0] === 9) return 3;       /* (else the frame was damaged on its way) */
    }
    return -1;
  }
  cc(want, wait = 900) { return new Promise(ok => { const got = {}, id = setTimeout(() => { this.ans = null; ok(null); }, wait); this.ans = (c, v) => { got[c] = v; if (c === want) { clearTimeout(id); this.ans = null; ok(got); } }; }); }
  /* slot 1 to 4; how: 'sysex', 'notes', or by itself whichever goes. Resolves {slot, seconds}; throws, saying why */
  async sendSample(slot, file, { how, progress } = {}) {
    if (!(this.caps & 1)) throw new Error('This Flotilla takes no samples: update it to 1.0.2.1 or later');
    if (!(slot >= 1 && slot <= 4)) throw new Error('Slots are 1 to 4');
    const E = FlotillaLink.ERR, fail = e => { throw new Error(E[e] || 'No answer from the FM-1'); }, u32 = v => [v & 255, v >> 8 & 255, v >> 16 & 255, v >>> 24];
    const secs = Math.round((file[4] | file[5] << 8) * 25 / (file[8] | file[9] << 8)) / 25;
    if (!how) how = this.caps & 2 && (!this.access || this.access.sysexEnabled) ? 'sysex' : 'notes';
    if (how === 'sysex') {
      let e = await this.ask([66, ...u32(file.length), ...u32(slot)]); if (e < 0 && this.caps & 4) return this.sendSample(slot, file, { how: 'notes', progress }); if (e) fail(e);      /* (nothing came back: this way does not carry SysEx) */
      for (let at = 0; at < file.length; at += 256) { e = await this.ask([68, ...u32(at), ...file.subarray(at, at + 256)]); if (e) fail(e); if (progress) progress(Math.min(1, (at + 256) / file.length)); }
      e = await this.ask([69], 5000, 1); if (e) fail(e); return { slot, seconds: secs };
    }
    let w = this.cc(67), r; this.link(65, slot); r = await w; if (!r) fail(-1); if (r[66] !== 1) fail(r[66]);
    const N = 48; let num = 0;
    for (let at = 0; at < file.length; at += N, num++) {
      const c = file.subarray(at, at + N); let ok = false;
      for (let t = 0; t < 8 && !ok; t++) {
        w = this.cc(67); this.link(67, num); let sum = 0;
        for (let i = 0; i < c.length; i += 3) { const a = c[i], b = c[i + 1] || 0, d = c[i + 2] || 0; this.send([0x9F, 64 | a >> 2, 64 | (a & 3) << 4 | b >> 4]); this.send([0x9F, 64 | (b & 15) << 2 | d >> 6, 64 | d & 63]); }
        for (let i = 0; i < Math.ceil(c.length / 3) * 3; i++) sum = sum + (i + 1) * (c[i] || 0) & 16383;
        this.link(68, sum & 127); this.link(69, sum >> 7); r = await w; if (r && r[66] > 2) fail(r[66]); ok = !!r && r[66] === 1 && r[67] === (num + 1 & 127);
      }
      if (!ok) { this.link(70, 0); fail(-1); }
      if (progress) progress(Math.min(1, (at + N) / file.length));
    }
    w = this.cc(67, 5000); this.link(70, 127); r = await w; if (!r) fail(-1); if (r[66] !== 9) fail(r[66]); return { slot, seconds: r[67] / 25 };
  }
  async deleteSample(slot) { const w = this.cc(67, 5000); this.link(71, slot === 'all' ? 5 : slot); const r = await w; if (!r) throw new Error('No answer from the FM-1'); if (r[66] !== 8) throw new Error(FlotillaLink.ERR[r[66]]); return r[67]; }       /* resolves which slots are full now, a bit each */
}
FlotillaLink.MAX = 30976; FlotillaLink.BANK = 15488;       /* the longest there is; what one free block of flash holds, in samples */
FlotillaLink.ERR = { 1: 'Bad message', 2: 'Part of it went missing', 3: 'Not started', 4: 'Busy: stop the FM-1 first', 5: 'No room: delete a sample', 6: 'The sound is damaged or too long', 7: 'The FM-1 could not write it' };
FlotillaLink.STEP = GM_TABLES.step;                      /* (its own steps, not the usual IMA ones) */
/* The clock, both ways. Ours is sent ahead with its times on it, so a busy page does not make it stumble: evenly, whatever the
 * app's swing is (the FM-1 swings by itself). Theirs is measured over a beat. */
class FlotillaClock {
  constructor(l) { this.l = l; this.bpm = 120; this.running = false; this.seen = []; }
  start(bpm, at) {                                    /* at: performance.now() of the first beat */
    if (bpm) this.bpm = bpm; this.halt(); this.running = true; this.next = Math.max(at || 0, performance.now() + 60);
    this.l.send([0xFA], this.next - 5); this.timer = setInterval(() => this.fill(), 25); this.fill(); return this.next;
  }
  tempo(bpm) { this.bpm = bpm; }
  fill() { const to = performance.now() + 120; while (this.next < to) { this.l.send([0xF8], this.next); this.next += 2500 / this.bpm; } }
  halt() { clearInterval(this.timer); this.running = false; }
  stop() { if (!this.running) return; this.halt(); this.l.send([0xFC], this.next); }
  hear(st, time) {
    if (st === 0xFA) { this.seen = []; this.l.emit('clock', { type: 'start', time }); return; }
    if (st === 0xFC) { this.l.emit('clock', { type: 'stop', time }); return; }
    if (st !== 0xF8) return;
    this.seen.push(time); if (this.seen.length > 97) this.seen.shift();
    const n = this.seen.length - 1; this.l.emit('clock', { type: 'tick', time, bpm: n >= 24 ? 2500 * n / (time - this.seen[0]) : 0 });
  }
}
/* (its name before: apps written for that one go on working) */
const GoldenmintLink = FlotillaLink, GoldenmintClock = FlotillaClock;
if (typeof module !== 'undefined') module.exports = { FlotillaLink, FlotillaClock, GoldenmintLink, GoldenmintClock };
