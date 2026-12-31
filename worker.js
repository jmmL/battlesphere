// The engine's worker: fetches the data bundles, mounts them, starts the program, and passes the page's requests to it.
'use strict';
importScripts('memfs.js', 'wasm_exec.js', 'load.js');

const say = (m, transfer) => postMessage(m, transfer);

let shown = 0;
const load = loader({
  log: (s) => say({ log: s }),
  progress: (done, total) => {
    const now = Date.now();
    if (now - shown < 250 && done !== total) return;
    shown = now;
    say({ progress: 'Loading ' + Math.floor((100 * done) / total) + '%' }); // not in MB: what is sent is packed, about a quarter of this
  },
});

// bundle mounts a data bundle, or only the files that `only` picks; at(path) is where a file goes, '' for nowhere.
async function bundle(mem, m, only, at = (path) => path) {
  if (only) for (const [path, data] of await load.some(m, 'data/', only)) mem.put(path, data);
  else {
    const all = await load.whole(m, 'data/');
    for (const [path, size] of m.blank || []) mem.blank(path, size);
    for (const [path, off, len] of m.files) if (at(path)) mem.put(at(path), all.subarray(off, off + len));
  }
  for (const d of m.dirs) mem.mkdirs(d);
}

// The port to the other engine (go/helper.go), and what the page needs to start a second one.
let link, shared;
const listen = () => { link.onmessage = (e) => self.gorgeLinkIn(e.data); };
self.gorgeLinkOut = (b) => { if (link) link.postMessage(b, [b.buffer]); };
const rest = new MessageChannel();
rest.port1.onmessage = () => self.gorgeRested();
self.gorgeRest = () => rest.port2.postMessage(0);

// The second engine reads only the card tables, not the cards' own files.
const tables = (path) => path.startsWith('/cards/kernel-tables/') || path === '/cards/cards.lock';

let game = () => ({}); // the server's record of a match, by its table and number

// from: what the main engine's worker loaded (the compiled program is shared, not compiled again), for a second engine.
async function boot(cfg, from) {
  const second = !!from;
  const mem = memfs((line) => say({ log: line }));
  game = (at) => Object.fromEntries(['json', 'intents', 'events', 'undone', 'times'].map((ext) => [ext, mem.read('/data/' + at + '.' + ext)]));
  self.fs = mem.fs;
  say({ status: 'Checking the files' });
  const [common, set, engine] = from ? from.lists : await Promise.all(['data/common.json', 'data/' + cfg.Set + '.json', 'engine.json'].map(load.json));
  load.expect(common.size + set.size + (second ? 0 : engine.size));
  await bundle(mem, common, second && tables);
  // cfg.Before: the lobby decks as they were before the last change, for a game begun with them.
  const [now, before] = ['/decks/', '/decks-before/'];
  await bundle(mem, set, false, (path) => (!cfg.Before ? (path.startsWith(before) ? '' : path) : path.startsWith(now) ? '' : path.replace(before, now)));
  mem.mkdirs('/data');
  mem.mkdirs('/tmp');

  cfg.Build = [common, set, engine].flatMap((m) => m.parts.map((p) => p.h)).join(' ');
  self.gorgeConfig = JSON.stringify(cfg);
  self.gorgeStatus = (s) => say({ status: s });
  self.gorgeFail = (s) => say({ fail: s });
  self.gorgeReady = () => { if (second) { listen(); mem.drop(() => true); } say({ ready: true }); };
  self.gorgeSecondOff = (why) => say({ secondOff: why });
  self.gorgeSave = (seed, intents) => say({ save: { seed, intents } });
  self.gorgeSaveTimes = (seed, times) => say({ times: { seed, times } });
  let times = ''; // of the game that is being made again: asked for after its answers
  self.gorgeResumeTimes = () => { const t = times; times = ''; return t; };
  self.gorgeResume = (seed) => {
    const r = resume;
    if (!r || r.seed !== seed) return '';
    resume = null;
    times = r.times || '';
    return r.intents;
  };
  self.gorgeResumeBefore = (seed) => !!resume && resume.seed === seed && resume.before; // asked before gorgeResume
  self.gorgeReply = (id, kind, v) => (kind === 'chunk' ? say({ id, kind, v }, [v.buffer]) : say({ id, kind, v }));

  const go = new Go();
  go.env = { HOME: '/', TMPDIR: '/tmp', GOGC: '50', ALINE_TIMES: '1', ORGANIC_PPROF: 'counters' };
  if (cfg.Check) go.env.ORGANIC_WASM_CHECK = '1';
  if (cfg.Record) go.env.CHECK_RECORD = '1';
  if (cfg.Trace) go.env.WEB_TRACE = '1';
  if (cfg.NoYield) go.env.WEB_NOYIELD = '1';
  go.exit = (c) => say({ fail: 'the engine stopped (code ' + c + ')' });
  let kern;
  go.importObject.kern = {};
  for (const f of ['gemmNT', 'gemmNN', 'wsize', 'insize', 'bufsize', 'rowsize', 'fwd', 'fwdrows']) go.importObject.kern[f] = (...a) => kern[f](...a);
  if (!second) {
    const kwasm = await load.bytes('kern.wasm');
    const compile = async () => { // in a function of its own: the 100 MB it reads are not kept
      const wasm = await load.whole(engine, '');
      say({ status: 'Compiling the engine (up to a minute)' });
      return WebAssembly.compile(wasm);
    };
    from = shared = { lists: [common, set, engine], program: await compile(), kern: await WebAssembly.compile(kwasm) };
  }
  const instance = await WebAssembly.instantiate(from.program, go.importObject);
  const memory = instance.exports.mem;
  self.gorgeBenchLine = (s) => say({ bench: s });
  const env = { memory, expf: (x) => Math.fround(Math.exp(x)), tanh: Math.tanh };
  kern = (await WebAssembly.instantiate(from.kern, { env })).exports;
  self.gorgeKern = kern; // the program moves the module's stack into its own memory as it starts
  say({ status: 'Starting the engine' });
  await go.run(instance);
}

let resume = null; // the saved game the page is about to remake

// Whatever goes wrong in here reaches the page's log.
addEventListener('error', (e) => say({ fail: 'engine error: ' + e.message + ' (' + (e.filename || '').split('/').pop() + ':' + e.lineno + ')' }));
addEventListener('unhandledrejection', (e) => say({ fail: 'engine error: ' + ((e.reason && (e.reason.stack || e.reason.message)) || e.reason) }));

onmessage = (e) => {
  const d = e.data;
  if (d.resume) resume = d.resume;
  else if (d.boot) { link = d.link; boot(d.boot, d.from).catch((x) => say({ fail: String((x && x.stack) || x) })); }
  else if (d.share !== undefined) { if (d.share) say({ shared }); shared = null; }
  else if (d.link) { link = d.link; listen(); }
  else if (d.gone) self.gorgeLinkIn(null);
  else if (d.record) say({ record: d.record, files: game(d.record) });
  else if (d.bench) self.gorgeBench();
  else if ('parity' in d) self.gorgeParity(d.parity);
  else if ('lessonTest' in d) self.gorgeLessonTest(d.lessonTest);
  else if (d.abort !== undefined) self.gorgeAbort && self.gorgeAbort(d.abort);
  else self.gorgeRequest(d.id, d.method, d.path, d.headers, d.body);
};
