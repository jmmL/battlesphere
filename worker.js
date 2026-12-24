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
    say({ progress: 'Loading ' + (done / 1e6).toFixed(0) + ' of ' + (total / 1e6).toFixed(0) + ' MB' });
  },
});

// bundle mounts a data bundle.
async function bundle(mem, m) {
  const all = await load.whole(m, 'data/');
  for (const [path, off, len] of m.files) mem.put(path, all.subarray(off, off + len));
  for (const d of m.dirs) mem.mkdirs(d);
}

async function boot(cfg) {
  const mem = memfs((line) => say({ log: line }));
  self.fs = mem.fs;
  say({ status: 'Checking the files' });
  const [common, set, engine] = await Promise.all(['data/common.json', 'data/' + cfg.Set + '.json', 'engine.json'].map(load.json));
  load.expect(common.size + set.size + engine.size);
  await bundle(mem, common);
  await bundle(mem, set);
  mem.mkdirs('/data');
  mem.mkdirs('/tmp');

  self.gorgeConfig = JSON.stringify(cfg);
  self.gorgeStatus = (s) => say({ status: s });
  self.gorgeFail = (s) => say({ fail: s });
  self.gorgeReady = () => say({ ready: true });
  self.gorgeSave = (seed, intents) => say({ save: { seed, intents } });
  self.gorgeResume = (seed) => {
    const r = resume;
    if (!r || r.seed !== seed) return '';
    resume = null;
    return r.intents;
  };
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
  const wasm = await load.whole(engine, '');
  const kwasm = await load.bytes('kern.wasm');
  say({ status: 'Compiling the engine (up to a minute)' });
  const { instance } = await WebAssembly.instantiate(wasm, go.importObject);
  // The memory is grown once, here, to more than the engine uses, so that it does not grow under kern.wasm later:
  // on an iPhone, answers went wrong while it did (the network check, 24 Dec 2026).
  const memory = instance.exports.mem, mb = () => memory.buffer.byteLength >> 20;
  if (!cfg.NoRoom) {
    try {
      memory.grow(Math.max(0, 768 - mb()) << 4); // 16 pages to the MB
    } catch (e) {
      say({ log: 'could not reserve memory: ' + e.message });
    }
  }
  say({ log: 'memory ' + mb() + ' MB' });
  self.gorgeBenchLine = (s) => { if (s === null) say({ log: 'memory after the test ' + mb() + ' MB' }); say({ bench: s }); };
  const env = { memory, expf: (x) => Math.fround(Math.exp(x)), tanh: Math.tanh };
  kern = (await WebAssembly.instantiate(kwasm, { env })).instance.exports;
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
  else if (d.boot) boot(d.boot).catch((x) => say({ fail: String((x && x.stack) || x) }));
  else if (d.bench) self.gorgeBench();
  else if (d.abort !== undefined) self.gorgeAbort && self.gorgeAbort(d.abort);
  else self.gorgeRequest(d.id, d.method, d.path, d.headers, d.body);
};
