// The engine's worker: fetches the data bundles, mounts them, starts the program, and passes the page's requests to it.
'use strict';
importScripts('memfs.js', 'wasm_exec.js');

const say = (m, transfer) => postMessage(m, transfer);

async function get(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + ': HTTP ' + r.status);
  return r;
}

// bundle mounts data/<name>: part by part, so that no file is held twice.
async function bundle(mem, name) {
  const m = await (await get('data/' + name + '.json')).json();
  const all = new Uint8Array(m.size);
  let at = 0;
  for (const p of m.parts) {
    say({ status: 'Loading ' + name + ' (' + Math.round((100 * at) / m.size) + '%)' });
    const b = new Uint8Array(await (await get('data/' + p)).arrayBuffer());
    all.set(b, at);
    at += b.length;
  }
  for (const [path, off, len] of m.files) mem.put(path, all.subarray(off, off + len));
  for (const d of m.dirs) mem.mkdirs(d);
}

async function boot(cfg) {
  const mem = memfs((line) => say({ log: line }));
  self.fs = mem.fs;
  await bundle(mem, 'common');
  await bundle(mem, cfg.Set);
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

  say({ status: 'Starting the engine' });
  const go = new Go();
  go.env = { HOME: '/', TMPDIR: '/tmp', GOGC: '50', ALINE_TIMES: '1' };
  if (cfg.Check) go.env.ORGANIC_WASM_CHECK = '1';
  go.exit = (c) => say({ fail: 'the engine stopped (code ' + c + ')' });
  let kern;
  go.importObject.kern = {};
  for (const f of ['gemmNT', 'gemmNN', 'wsize', 'insize', 'bufsize', 'rowsize', 'fwd', 'fwdrows']) go.importObject.kern[f] = (...a) => kern[f](...a);
  const [wasm, kwasm] = await Promise.all([
    (async () => {
      const m = await (await get('engine.json')).json();
      const all = new Uint8Array(m.size);
      let at = 0;
      for (const p of m.parts) {
        const b = new Uint8Array(await (await get(p)).arrayBuffer());
        all.set(b, at);
        at += b.length;
      }
      return all;
    })(),
    get('kern.wasm').then((r) => r.arrayBuffer()),
  ]);
  const { instance } = await WebAssembly.instantiate(wasm, go.importObject);
  const env = { memory: instance.exports.mem, expf: (x) => Math.fround(Math.exp(x)), tanh: Math.tanh };
  kern = (await WebAssembly.instantiate(kwasm, { env })).instance.exports;
  self.gorgeKern = kern; // the program moves the module's stack into its own memory as it starts
  await go.run(instance);
}

let resume = null; // the saved game the page is about to remake

onmessage = (e) => {
  const d = e.data;
  if (d.resume) resume = d.resume;
  else if (d.boot) boot(d.boot).catch((x) => say({ fail: String((x && x.stack) || x) }));
  else if (d.abort !== undefined) self.gorgeAbort && self.gorgeAbort(d.abort);
  else self.gorgeRequest(d.id, d.method, d.path, d.headers, d.body);
};
