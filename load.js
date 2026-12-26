// Downloads the app's large files in pieces, a few at a time. Each piece is retried, has a time limit for silence, is checked
// and is kept in the 'parts' cache as soon as it arrives, so a broken download goes on from where it stopped. Every
// failure names its file. (The service worker leaves these pieces to this file.)
'use strict';
const PARTS = 'parts';
const loader = ({ log, progress, tries = 5, silence = 5000, slow = 20000, pause = 1500, atOnce = 4 }) => {
  let done = 0, total = 0, gaveUp = false, heard = 0; // heard: when any piece last got something
  const report = (n) => { done += n; if (n > 0) heard = Date.now(); if (!gaveUp) progress(done, total); };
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
    // Each wait has its own limit; aborting is not relied on to end it. On a slow line the server may send the pieces one
    // after another, so a piece waits longer (up to `slow`) while others get theirs.
    const wait = async (promise) => {
      const from = Date.now();
      for (;;) try {
        return await within(promise, silence, '');
      } catch (e) {
        if (!e.message.startsWith(': no answer')) throw e;
        if (Date.now() - heard < silence && Date.now() - from < slow) continue;
        stop.abort();
        throw new Error('nothing arrived for ' + Math.round((Date.now() - from) / 100) / 10 + ' s (' + got + ' of ' + size + ' bytes)');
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

  // A file that got shorter has fewer pieces, and nothing asks for the last ones of the longer one again.
  async function dropRest(m, prefix) {
    try {
      const cache = typeof caches === 'undefined' ? null : await within(caches.open(PARTS), slow, 'opening storage');
      const stems = new Set(m.parts.map((p) => stem(new URL(prefix + p.f, self.location.href).href)));
      const file = (s) => s.replace(/\.\d+$/, ''), mine = new Set([...stems].map(file));
      for (const k of cache ? await within(cache.keys(), slow, 'listing stored pieces') : []) {
        const s = stem(k.url || k);
        if (mine.has(file(s)) && !stems.has(s)) await within(cache.delete(k), slow, 'dropping an old piece');
      }
    } catch (e) {
      log('old pieces of ' + prefix + ' not dropped: ' + why(e));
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

  // each calls use(bytes, at) for every one of parts ({ p, at }), reading `atOnce` of them at a time: most of a piece's time
  // is waiting for the server to start sending it. After a failure no further piece is begun.
  async function each(parts, prefix, use) {
    const left = parts.slice();
    gaveUp = false;
    const go = async () => {
      while (left.length && !gaveUp) {
        const { p, at } = left.shift();
        try {
          use(await part({ f: prefix + p.f, n: p.n, h: p.h }), at);
        } catch (e) {
          gaveUp = true; // and the pieces still on their way report no more progress over the failure
          throw e;
        }
      }
    };
    await Promise.all(Array.from({ length: atOnce }, go));
  }
  const placed = (m) => { let at = 0; return m.parts.map((p) => { const x = { p, at }; at += p.n; return x; }); };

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
      const inside = ({ p, at }) => files.filter((f) => f.off < at + p.n && f.off + f.data.length > at);
      await each(placed(m).filter((x) => inside(x).length), prefix, (b, at) => {
        for (const f of inside({ p: { n: b.length }, at })) f.data.set(b.subarray(Math.max(f.off - at, 0), f.off + f.data.length - at), Math.max(at - f.off, 0));
      });
      return files.map((f) => [f.path, f.data]);
    },
    // whole puts a file's pieces together. prefix is the folder the manifest's names are in.
    async whole(m, prefix) {
      const all = new Uint8Array(m.size);
      await each(placed(m), prefix, (b, at) => all.set(b, at));
      await dropRest(m, prefix);
      return all;
    },
  };
};
if (typeof module !== 'undefined') module.exports = { loader };
