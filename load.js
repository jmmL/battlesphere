// Downloads the app's large files in pieces, one at a time. Each piece is retried, has a time limit for silence, is checked
// and is kept in the 'parts' cache as soon as it arrives, so a broken download goes on from where it stopped. Every
// failure names its file. (The service worker leaves these pieces to this file.)
'use strict';
const PARTS = 'parts';
const loader = ({ log, progress, tries = 5, silence = 5000, slow = 20000, pause = 1500 }) => {
  let done = 0, total = 0;
  const report = (n) => { done += n; progress(done, total); };
  const why = (e) => (e && (e.name + ': ' + e.message)) || String(e);

  // Every piece is checked against the checksum in the list that names it, so the joined file is the one that was built.
  const sum = async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

  // within fails a promise that has not settled after ms: a phone browser can leave one hanging for ever, and then
  // nothing would be reported. what is the step, for the log.
  async function within(promise, ms, what) {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error(what + ': no answer for ' + ms / 1000 + ' s')), ms); })]);
    } finally {
      clearTimeout(timer);
    }
  }

  // fetchBytes reads url once, giving up if nothing arrives for `silence` ms.
  async function fetchBytes(url, size, hash) {
    const stop = new AbortController();
    let got = 0;
    // Each wait has its own limit; aborting is not relied on to end it.
    const wait = async (promise) => {
      try {
        return await within(promise, silence, '');
      } catch (e) {
        if (!e.message.startsWith(': no answer')) throw e;
        stop.abort();
        throw new Error('nothing arrived for ' + silence / 1000 + ' s (' + got + ' of ' + size + ' bytes)');
      }
    };
    try {
      // 'no-store': the pieces are kept here, so a second copy in the browser's own cache would only take room.
      const r = await wait(fetch(url, { signal: stop.signal, cache: 'no-store' }));
      if (!r.ok) throw new Error('HTTP ' + r.status);
      let bytes;
      if (r.body && r.body.getReader) {
        const reader = r.body.getReader();
        bytes = new Uint8Array(size);
        for (;;) {
          const { done: end, value } = await wait(reader.read());
          if (end) break;
          if (got + value.length > size) throw new Error('longer than the ' + size + ' bytes expected');
          bytes.set(value, got);
          got += value.length;
          report(value.length);
        }
      } else {
        bytes = new Uint8Array(await wait(r.arrayBuffer()));
        got = bytes.length;
        report(got);
      }
      if (got !== size) throw new Error('stopped at ' + got + ' of ' + size + ' bytes');
      if ((await within(sum(bytes), slow, 'checking')) !== hash) throw new Error('wrong checksum');
      return bytes;
    } catch (e) {
      report(-got);
      stop.abort();
      throw e;
    }
  }

  async function retrying(name, fn) {
    for (let n = 1; ; n++) {
      try {
        return await fn(n);
      } catch (e) {
        log('download ' + name + ' failed (try ' + n + ' of ' + tries + '): ' + why(e));
        if (n >= tries) throw new Error('could not download ' + name + ' (' + why(e) + ')');
        await new Promise((r) => setTimeout(r, pause * n));
      }
    }
  }

  // An updated file has a new name, so the copy kept under the old one would stay for ever.
  const stem = (url) => url.replace(/\?.*$/, '').replace(/(\.[0-9a-f]{12})?\.bin$/, '');
  async function dropOld(cache, url) {
    for (const k of await within(cache.keys(), slow, 'listing stored pieces')) {
      const u = k.url || k;
      if (u !== url && stem(u) === stem(url)) await within(cache.delete(k), slow, 'dropping an old piece');
    }
  }

  async function part(p) {
    const url = new URL(p.f, self.location.href).href;
    const began = Date.now(), took = () => ((Date.now() - began) / 1000).toFixed(1) + ' s';
    let cache;
    try {
      cache = typeof caches === 'undefined' ? null : await within(caches.open(PARTS), slow, 'opening storage');
      const hit = cache && (await within(cache.match(url), slow, 'looking in storage'));
      if (hit) {
        const bytes = new Uint8Array(await within(hit.arrayBuffer(), slow, 'reading from storage'));
        if (bytes.length === p.n && (await within(sum(bytes), slow, 'checking')) === p.h) {
          report(p.n);
          log(p.f + ': from storage, ' + took());
          return bytes;
        }
        log('stored copy of ' + p.f + ' was wrong: fetching it again');
        await within(cache.delete(url), slow, 'dropping a wrong piece');
      }
      if (cache) await dropOld(cache, url); // before the download, to leave room for it
    } catch (e) {
      log('stored copy of ' + p.f + ' unreadable: ' + why(e));
    }
    // A later try has an address of its own, so that it cannot be made to wait for the request that hung.
    const bytes = await retrying(p.f, (n) => fetchBytes(n === 1 ? url : url + '?try=' + n, p.n, p.h));
    log(p.f + ': downloaded, ' + took());
    try {
      if (cache) await within(cache.put(url, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } })), slow, 'saving');
    } catch (e) {
      // The app still runs; it will not start offline until this piece can be kept.
      log('could not keep ' + p.f + ' for offline use: ' + why(e));
    }
    return bytes;
  }

  return {
    json: (url) => retrying(url, async () => {
      const r = await fetch(url);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }),
    bytes: (url) => retrying(url, async () => {
      const r = await fetch(url);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.arrayBuffer();
    }),
    expect(bytes) { total += bytes; },
    // some gives copies of the files of m that want(path) picks, reading only the pieces that hold them.
    async some(m, prefix, want) {
      const files = m.files.filter(([path]) => want(path)).map(([path, off, len]) => ({ path, off, data: new Uint8Array(len) }));
      let at = 0;
      for (const p of m.parts) {
        const inside = files.filter((f) => f.off < at + p.n && f.off + f.data.length > at);
        if (inside.length) {
          const b = await part({ f: prefix + p.f, n: p.n, h: p.h });
          for (const f of inside) f.data.set(b.subarray(Math.max(f.off - at, 0), f.off + f.data.length - at), Math.max(at - f.off, 0));
        }
        at += p.n;
      }
      return files.map((f) => [f.path, f.data]);
    },
    // whole puts a file's pieces together. prefix is the folder the manifest's names are in.
    async whole(m, prefix) {
      const all = new Uint8Array(m.size);
      let at = 0;
      for (const p of m.parts) {
        const b = await part({ f: prefix + p.f, n: p.n, h: p.h });
        all.set(b, at);
        at += b.length;
      }
      return all;
    },
  };
};
if (typeof module !== 'undefined') module.exports = { loader };
