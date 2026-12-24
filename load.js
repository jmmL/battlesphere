// Downloads the app's large files in pieces. Each piece is retried, has a time limit for silence, is checked for length
// and is kept in the 'parts' cache as soon as it arrives, so a broken download goes on from where it stopped. Every
// failure names its file. (The service worker leaves these pieces to this file.)
'use strict';
const PARTS = 'parts';
const loader = ({ log, progress, tries = 5, silence = 45000, pause = 1500 }) => {
  let done = 0, total = 0, again = false; // again: a copy somewhere on the way was wrong, so go past the browser's
  const report = (n) => { done += n; progress(done, total); };
  const why = (e) => (e && (e.name + ': ' + e.message)) || String(e);

  // Every piece is checked against the checksum in the list that names it, so the joined file is the one that was built.
  const sum = async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

  // fetchBytes reads url once, giving up if nothing arrives for `silence` ms.
  async function fetchBytes(url, size, hash) {
    const stop = new AbortController();
    let timer, got = 0;

    const alive = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), silence); };
    try {
      alive();
      const r = await fetch(url, { signal: stop.signal, cache: again ? 'reload' : 'default' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      let bytes;
      if (r.body && r.body.getReader) {
        const reader = r.body.getReader();
        bytes = new Uint8Array(size);
        for (;;) {
          const { done: end, value } = await reader.read();
          if (end) break;
          alive();
          if (got + value.length > size) throw new Error('longer than the ' + size + ' bytes expected');
          bytes.set(value, got);
          got += value.length;
          report(value.length);
        }
      } else {
        bytes = new Uint8Array(await r.arrayBuffer());
        got = bytes.length;
        report(got);
      }
      if (got !== size) throw new Error('stopped at ' + got + ' of ' + size + ' bytes');
      if ((await sum(bytes)) !== hash) { again = true; throw new Error('wrong checksum'); }
      return bytes;
    } catch (e) {
      report(-got);
      throw stop.signal.aborted ? new Error('nothing arrived for ' + silence / 1000 + ' s (' + got + ' of ' + size + ' bytes)') : e;
    } finally {
      clearTimeout(timer);
    }
  }

  async function retrying(name, fn) {
    for (let n = 1; ; n++) {
      try {
        return await fn();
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
    for (const k of await cache.keys()) {
      const u = k.url || k;
      if (u !== url && stem(u) === stem(url)) await cache.delete(k);
    }
  }

  async function part(p) {
    const url = new URL(p.f, self.location.href).href;
    let cache;
    try {
      cache = typeof caches === 'undefined' ? null : await caches.open(PARTS);
      const hit = cache && (await cache.match(url));
      if (hit) {
        const bytes = new Uint8Array(await hit.arrayBuffer());
        if (bytes.length === p.n && (await sum(bytes)) === p.h) { report(p.n); return bytes; }
        log('stored copy of ' + p.f + ' was wrong: fetching it again');
        await cache.delete(url);
      }
      if (cache) await dropOld(cache, url); // before the download, to leave room for it
    } catch (e) {
      log('stored copy of ' + p.f + ' unreadable: ' + why(e));
    }
    const bytes = await retrying(p.f, () => fetchBytes(url, p.n, p.h));
    try {
      if (cache) await cache.put(url, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } }));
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
