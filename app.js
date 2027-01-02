self.battlesphereMade = {"engine": "67bc987c0bfb", "bots": ["c2 (Foundations)", "c2 (Modern Horizons 3)"], "app": "03d746687a78", "nets": {"fdn": {"name": "c2 (Foundations)", "net": "3f3af38897c2"}, "mh3": {"name": "c2 (Modern Horizons 3)", "net": "bc5c6451eb3d"}}, "share": {"url": "https://battlesphere-games.battlesphere.workers.dev", "askInEU": false}};
// What the game screen is told about a printed card, from Scryfall's record of it: the same answer as the server's
// (server/gorged/art.go in the engine: facts, faceFacts, asFaces); test/facts.test.js compares the two.
'use strict';
(() => {
  const VERSION = 2; // of a stored record: one without it is older, and holds no loyalty, defense, colours or melded card
  const PRINTED = ['mana_cost', 'type_line', 'oracle_text', 'power', 'toughness', 'loyalty', 'defense', 'colors'];
  const printed = (f, colors) => Object.fromEntries(PRINTED.map((k) => [k, k === 'colors' ? f.colors || colors : f[k]]).filter(([, v]) => v?.length));
  const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const faceOf = (c, name) => c.card_faces?.find((f) => same(f.name, name));

  // slim is the part of Scryfall's record that the phone keeps.
  const slim = (c) => {
    const pick = (f) => ({ name: f.name, ...printed(f), colors: f.colors, artist: f.artist, image_uris: f.image_uris && { art_crop: f.image_uris.art_crop } });
    const melded = c.layout === 'meld' && c.all_parts?.find((p) => p.component === 'meld_result' && p.name !== c.name)?.name;
    return { ...pick(c), card_faces: c.card_faces?.map(pick), v: VERSION, ...(melded && { melded }) };
  };

  // facts answers /cards/named for one name. melded is the record of the card this one melds into, printed on its back.
  const facts = (c, name, melded) => {
    const faces = melded ? [c, melded] : c.card_faces || [];
    const out = { v: VERSION, name: c.name, ...printed(c) };
    if (!faces.length) return out;
    const own = faces.find((f) => same(f.name, name));
    const face = own || faces[0];
    // A part is read whole: the record of an adventure or split card joins both ("{2}{R} // {1}{R}").
    const named = { v: VERSION, name: own ? own.name.trim() : c.name, ...(face.type_line || face.oracle_text ? printed(face, c.colors) : printed(c)) };
    const each = new Map();
    for (const f of faces) if (f.name.trim() && !each.has(f.name.trim())) each.set(f.name.trim(), { name: f.name.trim(), ...printed(f, c.colors) });
    return each.size > 1 ? { ...named, faces: [...each.values()] } : named;
  };

  const api = { VERSION, slim, facts, faceOf };
  if (typeof module !== 'undefined') module.exports = api; else self.webappFacts = api;
})();
// The history of finished games, kept in the browser's own storage on this device. What is sent of a game is in share.js.
// A game is a line of facts (what the History page counts) and its record: how it was made, every answer, and the events,
// as the Mac's server writes them to data-aline/<table>/1.{json,intents,events}. A lesson is what one search for a turning
// point found or didn't, with the positions it shows, so that it can be opened again without another search.
'use strict';
(() => {
  const FORMAT = 1;
  const rows = (text) => text.split('\n').filter(Boolean).map((l) => JSON.parse(l));

  // facts reads a record. The person's seat is `me`. Seat 0 is left out of an event, as the server writes them.
  const KIND = { turn: 9, lost: 18 }; // engine/events: a turn begins, a player has lost
  const facts = ({ json, intents, events }) => {
    const m = JSON.parse(json), ev = rows(events), said = rows(intents);
    const me = Math.max(0, m.seats.findIndex((s) => s.human)), seat = (x) => x.player || 0;
    const asked = new Set(ev.filter((e) => e.text === 'mulligan').map((e) => e.seq));
    // Up to the hand a player keeps (choice 0): which cards then go to the bottom is asked under the same name.
    const again = (p) => said.filter((i) => asked.has(i.seq) && seat(i) === p).findIndex((i) => !i.choices?.[0]);
    const lost = ev.find((e) => e.kind === KIND.lost && e.text === 'conceded');
    const first = ev.find((e) => e.kind === KIND.turn);
    return {
      result: m.winner === null || m.winner === undefined ? 'draw' : m.winner === me ? 'won' : 'lost',
      conceded: !!lost && seat(lost) === me, onPlay: !!first && seat(first) === me, turns: m.turns,
      mulligans: Math.max(0, again(me)), botMulligans: Math.max(0, again(1 - me)),
      deck: m.seats[me].deck_id || m.seats[me].deck, botDeck: m.seats[1 - me].deck_id || m.seats[1 - me].deck, bot: m.bot_policy,
    };
  };

  // merge adds an answer about a lesson to what is known of it: ?have=N answers hold only the better line's steps after the first N.
  const merge = (old, answer, have) => {
    if (answer.state !== 'found' && answer.state !== 'none') return old;
    const l = answer.lesson;
    if (!l) return old?.lines ? old : { state: 'none', more: !!answer.more }; // a second search does not undo what one found
    if (!have) return { state: 'found', more: !!answer.more, lines: l };
    if (!old?.lines || old.lines.best.length < have) return old; // steps are missing between the two
    return { state: 'found', more: !!answer.more, lines: { ...old.lines, best: [...old.lines.best.slice(0, have), ...l.best] } };
  };
  // gist is a lesson in words and numbers, without its positions.
  const gist = ({ state, more, lines }) => {
    const says = (steps) => steps.filter((s) => s.say.length).map((s) => ({ seat: s.seat, say: s.say }));
    return { state, more, ...(lines && { onTurn: lines.turn, ownWin: lines.own_win, bestWin: lines.best_win, own: says(lines.own), best: says(lines.best) }) };
  };

  const pack = async (text) => {
    if (typeof CompressionStream === 'undefined') return { text };
    return { gz: new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()) };
  };
  const unpack = ({ text, gz }) => (gz ? new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).text() : text);

  // A database of its own: the one with the card records can be cleared or changed without touching the games.
  let dbp;
  const open = () => (dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('battlesphere.history', 1);
    r.onupgradeneeded = () => {
      for (const s of ['games', 'records']) r.result.createObjectStore(s, { keyPath: 'id' });
      for (const s of ['lessons', 'positions']) r.result.createObjectStore(s, { keyPath: ['game', 'turn'] });
    };
    r.onsuccess = () => {
      r.result.onclose = () => { dbp = null; };
      r.result.onversionchange = () => { dbp = null; r.result.close(); };
      res(r.result);
    };
    r.onerror = () => { dbp = null; rej(r.error); };
  }));
  // An iPhone can close the database of a page in the background without a word: what fails is tried once more on a new
  // connection. Every write puts a whole row by its id, so twice is the same as once.
  const tx = (...a) => once(...a).catch(() => { dbp?.then((d) => d.close(), () => {}); dbp = null; return once(...a); });
  const once = async (stores, mode, fn) => {
    const t = (await open()).transaction(stores, mode);
    const r = fn(...stores.map((s) => t.objectStore(s)));
    return new Promise((res, rej) => { t.oncomplete = () => res(r?.result); t.onerror = t.onabort = () => rej(t.error); });
  };

  const history = {
    // add keeps a finished game. about: id, set, started, and what played (the page knows these).
    async add(about, record) {
      const row = { format: FORMAT, ...about, ...facts(record) };
      const packed = await pack(JSON.stringify(record));
      await tx(['games', 'records'], 'readwrite', (g, r) => { r.put({ id: row.id, ...packed }); g.put(row); });
      return row;
    },
    // addLesson keeps what a search found. turn: the one asked for, 0 for a search of the whole game; onTurn: the lesson's.
    async addLesson(game, turn, lesson, about) {
      const row = { format: FORMAT, game, turn, ...about, ...gist(lesson) };
      const packed = lesson.lines && await pack(JSON.stringify(lesson.lines));
      await tx(['lessons', 'positions'], 'readwrite', (l, p) => { l.put(row); if (packed) p.put({ game, turn, ...packed }); });
      return row;
    },
    games: () => tx(['games'], 'readonly', (s) => s.getAll()),
    lessons: () => tx(['lessons'], 'readonly', (s) => s.getAll()),
    // lines are a kept lesson's own, with the board at each step.
    lines: async (game, turn) => { const x = await tx(['positions'], 'readonly', (s) => s.get([game, turn])); return x ? JSON.parse(await unpack(x)) : null; },
    // game is one game's line of facts and its record.
    async game(id) {
      const [row, x] = [await tx(['games'], 'readonly', (s) => s.get(id)), await tx(['records'], 'readonly', (s) => s.get(id))];
      return row && x ? { row, record: JSON.parse(await unpack(x)) } : null;
    },
    count: () => tx(['games'], 'readonly', (s) => s.count()),
    // file is everything, as the parts of a JSON file, made game by game: import can tell games apart by their ids.
    async file() {
      const [games, lessons] = [await history.games(), await history.lessons()];
      const parts = [JSON.stringify({ battlesphere: 'history', format: FORMAT }).slice(0, -1) + ',"games":['];
      const one = async (store, key) => { const x = await tx([store], 'readonly', (s) => s.get(key)); return x ? Promise.resolve(unpack(x)).catch(() => 'null') : 'null'; }; // one that can't be read doesn't stop the rest
      for (const [i, g] of games.entries()) {
        const mine = [];
        for (const l of lessons.filter((x) => x.game === g.id)) mine.push(JSON.stringify(l).slice(0, -1) + ',"lines":' + await one('positions', [l.game, l.turn]) + '}');
        parts.push(new Blob([(i ? ',\n' : '\n') + JSON.stringify(g).slice(0, -1) + ',"record":' + await one('records', g.id) + ',"lessons":[' + mine.join(',') + ']}']));
      }
      return [...parts, ']}\n'];
    },
  };
  if (typeof module !== 'undefined') module.exports = { facts, merge, gist };
  else self.gameHistory = { ...history, merge };
})();
// Sends finished games to the service in play/share. Players can turn that off, except where no law asks for it (noSwitch). A game waits here until it has
// arrived; whatever fails is left for the next start, the next game or the next time the phone is online, and nothing in a
// game waits for it. Only games that end after the notice has been on the screen are sent.
'use strict';
(() => {
  const KEY = 'webapp.share', SETTLED = 60_000, OLD = 30 * 86_400_000, MOST = 100;
  const FACTS = ['format', 'set', 'decks', 'result', 'conceded', 'onPlay', 'turns', 'mulligans', 'botMulligans', 'deck', 'botDeck', 'bot'];
  const MADE = ['engine', 'app', 'net', 'botName', 'limit'];
  const pick = (x, keys) => Object.fromEntries(keys.map((k) => [k, x[k]]));

  // message is a game as it is sent: chosen fields only, without times. row and record: as the history keeps them.
  const message = (item, row, record) => ({
    ...pick(row, FACTS), id: item.id, resumed: item.resumed, made: pick(row, MADE), record,
    ...(row.began && { began: pick(row.began, MADE) }), ...(item.ticket && { ticket: item.ticket }),
  });

  // fixed: the player gets no switch. Who turned sharing off elsewhere keeps both the switch and the no.
  const make = ({ url, ask, fixed, fetch, store, read, log, now = Date.now }) => {
    let mem = {}, no = false; // no: turned off since the page opened, also when the storage refuses to keep that
    const state = () => { try { return JSON.parse(store.getItem(KEY)) || {}; } catch { return mem; } };
    const change = (fn) => { mem = state(); fn(mem); try { store.setItem(KEY, JSON.stringify(mem)); } catch (e) { log('sharing not kept: ' + e.message); } };
    const on = () => !!url && !no && !state().off;
    const active = () => on() && !!(ask ? state().yes : state().told); // ask: nothing before a yes
    const post = async (path, body) => fetch(url + path, { method: 'POST', body, credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout?.(20_000) });

    // A ticket is fetched ahead, so that a new game never waits: number.seed.last day.signature.
    const usable = (t) => !!t && +t.split('.')[2] * 86_400_000 > now() + OLD;
    let asking;
    const ahead = () => {
      if (!active() || usable(state().ticket)) return asking;
      return asking ||= post('/ticket').then(async (r) => {
        const t = r.ok ? await r.text() : '';
        if (/^[0-9a-f]{24}\.\d{1,20}\.\d+\.[0-9a-f]{64}$/.test(t)) change((s) => { if (!s.off) s.ticket = t; });
      }).catch(() => {}).finally(() => { asking = null; });
    };

    let sending, later;
    const send = () => (sending ||= (async () => {
      // A game too young to go, as after the app is reopened, is looked at again when its time has come.
      const young = (state().waiting || []).map((x) => x.at + SETTLED - now()).filter((ms) => ms > 0);
      clearTimeout(later);
      if (young.length && active()) later = setTimeout(send, Math.min(SETTLED, ...young) + 1000);
      for (const item of state().waiting || []) {
        if (!active()) return;
        if (now() - item.at < SETTLED) continue; // the last answer may still be taken back, and the game go on
        let done = now() - item.at > OLD;
        if (!done) {
          let kept;
          try { kept = await read(item.game); } catch (e) { log('not read: ' + (e?.message || e)); continue; }
          if (kept) {
            const packed = new Blob([JSON.stringify(message(item, kept.row, kept.record))]).stream().pipeThrough(new CompressionStream('gzip'));
            const body = await new Response(packed).arrayBuffer();
            if (!active()) return;
            const r = await post('/game', body);
            if (r.status >= 500 && r.status !== 503) { log('the service fails on a game: ' + r.status); continue; }
            if (!r.ok && (r.status === 503 || r.status === 429 || r.status === 408)) throw new Error('the service says ' + r.status);
            log(r.ok ? 'game shared' : 'game not taken: ' + r.status);
          }
          done = true;
        }
        if (done) change((s) => { s.waiting = (s.waiting || []).filter((x) => x.id !== item.id || x.at !== item.at); });
      }
    })().catch((e) => log('sharing waits: ' + (e?.message || e))).finally(() => { sending = null; }));

    return {
      on: () => (ask ? active() : on()), ahead, send, first: !!ask, choice: () => !!ask || !fixed || !on(),
      asks: () => on() && !state().answered,
      seen: () => { change((s) => { s.told = true; }); ahead(); },
      set: (yes) => { no = !yes; change((s) => { s.told = s.answered = true; if (yes) { s.yes = true; delete s.off; } else { s.off = true; delete s.yes; delete s.waiting; delete s.ticket; } }); },
      // deal puts the ticket's seed into a request for a new game; taken gives the ticket to the game made with it.
      deal: (body) => {
        const t = active() && state().ticket;
        return usable(t) && /^\s*\{\s*"/.test(body) && !('seed' in JSON.parse(body)) ? body.replace('{', '{"seed":' + t.split('.')[1] + ',') : body;
      },
      taken: (seed) => {
        const t = active() && state().ticket;
        if (!t || t.split('.')[1] !== seed) return undefined;
        change((s) => { delete s.ticket; });
        ahead();
        return t;
      },
      // finished: a game has been put into the history. One with a pasted decklist stays here: a list can hold anything.
      finished: (game, g) => {
        if (!active() || typeof CompressionStream === 'undefined' || JSON.parse(g.body).decks) return;
        // The same name if its end is taken back and it ends again: the service keeps the first it gets.
        const { ticket, resumed = [] } = g, id = g.shared ||= [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, '0')).join('');
        change((s) => { s.waiting = [...(s.waiting || []).filter((x) => x.game !== game), { id, game, ticket, resumed, at: now() }].slice(-MOST); });
        setTimeout(send, SETTLED + 1000);
      },
    };
  };
  // inEU: whether the device's clock is set to a place in the EU or the EEA, where the law wants a yes before games are sent. The
  // clock is read here and not sent.
  const OUTSIDE = /^Europe\/(Belfast|Belgrade|Chisinau|Guernsey|Isle_of_Man|Istanbul|Jersey|Kaliningrad|Kiev|Kirov|Kyiv|London|Minsk|Moscow|Podgorica|Samara|Sarajevo|Saratov|Simferopol|Skopje|Tirane|Tiraspol|Ulyanovsk|Uzhgorod|Volgograd|Zaporozhye|Zurich)$/;
  const inEU = (zone = Intl.DateTimeFormat().resolvedOptions().timeZone) => (/^Europe\//.test(zone) && !OUTSIDE.test(zone))
    || /^(Atlantic\/(Azores|Canary|Madeira|Reykjavik)|Asia\/(Famagusta|Nicosia)|Africa\/Ceuta|Arctic\/Longyearbyen|America\/(Cayenne|Guadeloupe|Marigot|Martinique)|Indian\/(Mayotte|Reunion))$/.test(zone);
  // noSwitch: whether the device's clock is set to a place in the US, Canada, Australia or New Zealand, where we found no law that wants a
  // way to turn sharing off (play/share/README.md). Any other place, or a clock that doesn't say, keeps the switch.
  const FREE = /^(Australia\/\w+|Antarctica\/Macquarie|Pacific\/(Auckland|Chatham|Honolulu)|America\/(Adak|Anchorage|Atikokan|Atka|Blanc-Sablon|Boise|Cambridge_Bay|Chicago|Coral_Harbour|Creston|Dawson|Dawson_Creek|Denver|Detroit|Edmonton|Fort_Nelson|Fort_Wayne|Glace_Bay|Goose_Bay|Halifax|Indiana\/\w+|Indianapolis|Inuvik|Iqaluit|Juneau|Kentucky\/\w+|Knox_IN|Los_Angeles|Louisville|Menominee|Metlakatla|Moncton|Montreal|New_York|Nipigon|Nome|North_Dakota\/\w+|Pangnirtung|Phoenix|Rainy_River|Rankin_Inlet|Regina|Resolute|Shiprock|Sitka|St_Johns|Swift_Current|Thunder_Bay|Toronto|Vancouver|Whitehorse|Winnipeg|Yakutat|Yellowknife))$/;
  const noSwitch = (zone = Intl.DateTimeFormat().resolvedOptions().timeZone) => FREE.test(zone);
  if (typeof module !== 'undefined') module.exports = { make, message, inEU, noSwitch };
  else self.gameShare = { make, inEU, noSwitch };
})();
// The page's side of the web app. It runs before the game screen's own script: it starts the engine worker, carries
// the screen's requests to it (fetch and EventSource never leave the device), answers card lookups from the phone's
// copy of Scryfall's records, and draws the loading screen and the settings panel.
'use strict';
(() => {
  const BASE = new URL('.', document.currentScript.src).pathname.replace(/\/$/, '');
  const search = location.search; // read now: the screen rewrites the address
  for (const [name, content] of [['gorge-base', BASE], ['gorge-cards', BASE], ['gorge-in-page', '']]) {
    const m = document.createElement('meta');
    m.name = name;
    m.content = content;
    document.head.append(m);
  }

  const settings = Object.assign({ set: 'fdn', limit: 0, second: 'on' }, JSON.parse(localStorage.getItem('webapp.settings') || '{}'));
  const save = () => localStorage.setItem('webapp.settings', JSON.stringify(settings));
  const t0 = performance.now();
  const lines = [];
  const log = (s) => {
    lines.push(((performance.now() - t0) / 1000).toFixed(2) + ' ' + s);
    if (lines.length > 4000) lines.splice(0, 1000);
  };
  addEventListener('error', (e) => log('page error: ' + e.message));
  addEventListener('unhandledrejection', (e) => log('page error: ' + e.reason));
  try {
    if (typeof PerformanceObserver !== 'undefined') {
      let lastSlow = -5000;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (e.duration >= 500 && e.startTime - lastSlow >= 5000) {
            lastSlow = e.startTime;
            log('slow frame: ' + Math.round(e.duration) + 'ms');
          }
        }
      }).observe({ type: 'longtask', buffered: true });
    }
  } catch (_) {}
  const realFetch = self.fetch.bind(self);
  const el = (tag, props, ...kids) => {
    const n = Object.assign(document.createElement(tag), props);
    n.append(...kids);
    return n;
  };

  // ---- the engine worker ----
  let worker, ready, failed, isReady = false;
  const started = new Promise((res, rej) => { ready = res; failed = rej; });
  const calls = new Map();
  let nextID = 1;
  let before; // whether the engines run on the decks before (DECKS); the same for both, as long as the page lives
  const bootConfig = () => {
    const q = new URLSearchParams(search);
    const g = saved();
    before ??= q.has('before') || !!g && g.set === settings.set && resumable(g) && (g.decks || 1) === DECKS[g.set] - 1;
    return { Set: settings.set, Before: before, TimeLimitMs: settings.limit * 1000, Check: q.has('check'), Trace: q.has('trace'), NoYield: q.has('noyield'), Moves: +q.get('moves') || 0 };
  };
  const boot = async () => {
    // Card images are served by the service worker, so wait until it controls the page.
    if (navigator.serviceWorker) {
      const had = !!navigator.serviceWorker.controller;
      // A newer version of the app has taken over: start again with its files, unless a game is already up.
      let running = false;
      started.then(() => { running = true; }, () => {});
      if (had) navigator.serviceWorker.addEventListener('controllerchange', () => { if (!running) location.reload(); });
      const reg = await navigator.serviceWorker.register(BASE + '/sw.js', { scope: BASE + '/', updateViaCache: 'none' });
      reg.update().catch((e) => log('update check: ' + e.message));
      if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
    }
    worker = new Worker(BASE + '/worker.js');
    worker.onerror = (e) => fail('the engine stopped: ' + (e.message || 'its script did not load'));
    // Silence while loading is a failure too: say where it stopped.
    let last = 'starting the worker', watch;
    const heard = () => { clearTimeout(watch); watch = setTimeout(() => fail('no progress for 3 minutes; last step: ' + last), 180000); };
    heard();
    worker.onmessage = (e) => {
      const d = e.data;
      if (d.ready || d.fail) clearTimeout(watch);
      else if (d.progress !== undefined || d.status || d.log !== undefined) { if (!isReady && !broken) heard(); }
      if (d.progress !== undefined) { last = d.progress; splash(d.progress); }
      else if (d.status) { last = d.status; log(d.status); splash(d.status); }
      else if (d.log !== undefined) log(d.log);
      else if (d.ready) { isReady = true; log('ready'); ready(); offerGame(); wantSecond(); }
      else if (d.save) keep(d.save);
      else if (d.times) timed.set(d.times.seed, d.times.times);
      else if (d.record) recorded(d);
      else if (d.shared) startSecond(d.shared);
      else if (d.secondOff) endSecond('ended: ' + d.secondOff);
      else if (d.bench !== undefined) benchSays(d.bench);
      else if (d.fail) fail(d.fail);
      else calls.get(d.id)?.(d.kind, d.v);
    };
    worker.postMessage({ boot: bootConfig() });
  };
  // ---- the second engine: another copy of the program on another core, playing half of each search's imagined games ----
  // The bot never needs it. A phone short of memory closes the whole page without a word, so a mark says that the page
  // is in view with two engines; if the next start finds the mark, the page was closed that way, and one engine is used
  // from then on (the settings panel can turn the second on again).
  const MARK = 'webapp.second';
  let second, secondDone, ended = false, letGo = () => {};
  const secondUp = new Promise((r) => { secondDone = r; }); // settled once it is up, or will not be
  const mark = () => { if (second && document.visibilityState === 'visible') localStorage.setItem(MARK, '1'); else localStorage.removeItem(MARK); };
  document.addEventListener('visibilitychange', () => second && mark());
  addEventListener('pagehide', () => { if (second) localStorage.removeItem(MARK); });
  addEventListener('pageshow', () => second && mark());
  const endSecond = (why) => {
    if (ended) return;
    ended = true;
    if (second) { second.terminate(); second = null; worker.postMessage({ gone: true }); localStorage.removeItem(MARK); }
    else worker.postMessage({ share: false });
    letGo();
    log('second engine: ' + why);
    secondDone();
  };
  // One page at a time has a second engine: free is called with whether this one may.
  const claimSecond = (free) => {
    if (!navigator.locks) return free(true);
    navigator.locks.request('webapp.second', { ifAvailable: true }, (lock) => {
      const held = lock && new Promise((r) => { letGo = r; });
      free(!!lock);
      return held;
    }).catch((e) => log('second engine: ' + e.message));
  };
  const wantSecond = () => {
    const q = new URLSearchParams(search);
    if (q.has('copies') || (q.get('engines') || (settings.second === 'on' ? '2' : '1')) === '1') return endSecond('not wanted');
    claimSecond((mine) => {
      if (!mine) return endSecond('another tab has one');
      if (localStorage.getItem(MARK)) {
        localStorage.removeItem(MARK);
        if (!q.has('engines')) {
          settings.second = 'off';
          save();
          return endSecond('the page was closed while it ran, probably for lack of memory: one engine from now on (settings)');
        }
      }
      worker.postMessage({ share: true });
    });
  };
  const startSecond = (shared) => {
    if (ended) return;
    try {
      const { port1, port2 } = new MessageChannel();
      second = new Worker(BASE + '/worker.js');
      mark();
      second.onerror = (e) => endSecond('stopped: ' + (e.message || 'its script did not load'));
      second.onmessage = ({ data: d }) => {
        if (d.fail) endSecond('stopped: ' + d.fail);
        else if (d.log !== undefined) log('second engine: ' + d.log);
        else if (d.ready) { worker.postMessage({ link: port1 }, [port1]); secondDone(); }
      };
      second.postMessage({ boot: Object.assign(bootConfig(), { Helper: true }), from: shared, link: port2 }, [port2]);
    } catch (e) {
      endSecond('did not start: ' + e.message);
    }
  };
  const uiDiag = () => {
    try {
      const lay = JSON.parse(localStorage.getItem('gorge.layouts.v1') || 'null');
      const ps = JSON.parse(localStorage.getItem('gorge.playsettings.v1') || 'null');
      const g = saved();
      const panels = lay?.current?.panels;
      return JSON.stringify({
        vp: innerWidth + 'x' + innerHeight,
        rail: panels?.rail ?? 'default',
        prompt: panels?.prompt?.placement ?? 'default',
        play: ps ? { preset: ps.preset, autoPass: ps.autoPass } : 'default',
        game: g ? { set: g.set, decks: g.decks, seed: g.seed, n: JSON.parse(g.intents || '[]').length } : null,
      });
    } catch (_) {
      return 'unavailable';
    }
  };
  const report = () => [navigator.userAgent, 'cores ' + navigator.hardwareConcurrency, 'settings ' + JSON.stringify(settings), 'ui ' + uiDiag(), '--- log ---', ...lines].join('\n');

  // loaded waits for the engine and meanwhile shows how far the download is, which can take a minute.
  let watching = () => {};
  const loaded = async (show) => {
    if (!isReady) {
      watching = show;
      show(pending || 'Loading');
    }
    try { await started; } finally { watching = () => {}; }
  };

  // ---- the speed test: the engine's fixed moves, then how much more the network maths does on several cores ----
  let benchSays = () => {};
  const cores = (n) => new Promise((res, rej) => {
    const all = [...Array(n)].map(() => new Worker(BASE + '/corebench.js'));
    let got = 0, sum = 0;
    for (const w of all) {
      w.onerror = (e) => rej(new Error(e.message || 'core test did not start'));
      w.onmessage = (e) => {
        if (e.data.fail) return rej(new Error(e.data.fail));
        sum += e.data.rate;
        if (++got === n) { all.forEach((x) => x.terminate()); res(sum); }
      };
      w.postMessage({ ms: 3000 });
    }
  });
  const speedTest = async (show) => {
    await loaded(show);
    show('starting the second engine');
    await Promise.race([secondUp, new Promise((r) => setTimeout(r, 90000))]);
    log('speed test started');
    await new Promise((done) => {
      benchSays = (s) => { if (s === null) return done(); log(s); show(s); };
      worker.postMessage({ bench: true });
    });
    let one = 0;
    for (const n of [1, 2, 3, 4, 6]) {
      show('testing ' + n + (n > 1 ? ' cores' : ' core'));
      const rate = await cores(n);
      one = one || rate;
      log('RESULT network maths on ' + n + ' workers: ' + rate.toFixed(1) + ' GFLOP/s, ' + (rate / one).toFixed(2) + 'x one worker');
    }
    log('speed test finished');
  };
  // The teacher's speed test: the search for a turning point in a recorded lost game (lesson-SET.json), in one without a lesson
  // ('none') or in another (?game=none or URL).
  const lessonTest = async (show, from) => {
    await loaded(show);
    const rec = from && from !== 'none' ? await (await realFetch(from)).text() : from || '';
    show('starting the second engine');
    await Promise.race([secondUp, new Promise((r) => setTimeout(r, 90000))]);
    await new Promise((done) => {
      benchSays = (s) => { if (s === null) return done(); log(s); show(s); };
      worker.postMessage({ lessonTest: rec });
    });
    log('lesson test finished');
  };
  // ?parity=FILE plays the recorded games of play/parity (test/parity.js): the bot must be offered and choose what the evaluator did.
  const parity = async (file) => {
    await started;
    const games = await (await realFetch(file, { method: 'POST' })).text(); // a test answers it; a GET would go to the offline cache
    await new Promise((done) => {
      benchSays = (s) => (s === null ? done() : log(s));
      worker.postMessage({ parity: games });
    });
  };
  // ?speedtest&copies=N asks whether this device can hold N engines at once, which searching on N cores needs: one
  // more engine at a time is started, and then all of them run the speed test together.
  const copies = async (n) => {
    await started;
    const all = [worker];
    const extra = (k) => new Promise((res, rej) => {
      const w = new Worker(BASE + '/worker.js');
      w.onerror = (e) => rej(new Error('copy ' + k + ': ' + (e.message || 'stopped')));
      w.onmessage = ({ data: d }) => {
        if (d.ready) res(w);
        else if (d.fail) { log('copy ' + k + ' failed: ' + d.fail); rej(new Error(d.fail)); }
      };
      w.postMessage({ boot: bootConfig() });
    });
    for (let k = 2; k <= n; k++) {
      log('starting engine copy ' + k + ' of ' + n);
      all.push(await extra(k));
      log('RESULT ' + k + ' engines are up');
    }
    const began = Date.now();
    await Promise.all(all.map((w, i) => new Promise((res, rej) => {
      const line = (s) => {
        if (s === null) return res();
        if (/^(RESULT|speed test)/.test(s)) log('copy ' + (i + 1) + ': ' + s);
      };
      if (i === 0) benchSays = line;
      else w.onmessage = ({ data: d }) => { if (d.bench !== undefined) line(d.bench); else if (d.fail) rej(new Error(d.fail)); };
      w.postMessage({ bench: true });
    })));
    log('RESULT ' + n + ' engines each played the test at once in ' + ((Date.now() - began) / 1000).toFixed(1) + ' s');
  };
  // ?speedtest runs the test by itself; &report=NAME also posts the log there, for a test driven from a computer.
  // &set=fdn or mh3 picks the cards.
  const auto = async (query) => {
    const to = query.get('report');
    const post = () => to && fetch(to, { method: 'POST', body: report() }).catch(() => {});
    const every = setInterval(post, 3000);
    try {
      const n = +query.get('copies');
      if (query.has('parity')) await parity(query.get('parity')); else if (n) await copies(n); else if (query.has('lessontest')) await lessonTest(() => {}, query.get('game')); else await speedTest(() => {});
    } catch (e) {
      log('speed test failed: ' + e.message);
    }
    clearInterval(every);
    log('automatic run over');
    post();
  };
  const screen = () => {
    share.ahead();
    share.send();
    const s = el('script', { type: 'module', src: BASE + '/' + document.querySelector('meta[name="webapp-screen"]').content });
    s.onload = () => { splash(null); tell(); };
    s.onerror = () => fail('the game screen did not load');
    if (document.body) document.head.append(s); else addEventListener('DOMContentLoaded', () => document.head.append(s));
  };
  const fail = (why, engine) => {
    log('failed: ' + why);
    if (engine && second && !ended) { // it may be the second engine's memory that the first one lacked
      settings.second = 'off';
      save();
      log('second engine: off from now on (settings)');
    }
    if (engine) endSecond('ended with the first');
    splash('Something went wrong: ' + why); broken = true; failed(new Error(why));
  };

  // ---- the game in progress ----
  // iOS closes pages in the background, and the game server with them. The page keeps how the game was made and every
  // answered decision; the same request and seed make the same game, and the decisions are played into it again.
  const GAME = 'webapp.game';
  // Which questions and menus a game is played with, kept in the saved game: an answer is a place in a menu, so in a changed
  // menu it means another play. 4: every MH3 card (29 Dec 2026), which changed menus of both sets. 5: the engine's payment
  // planner (30 Dec 2026). 6: costs that pick several cards, such as two sacrifices (31 Dec 2026). 7: announced choices add events,
  // which renumber every later question (2 Jan 2027). Raise it with every engine
  // that changes one; a game with other rules isn't resumed. A saved game with noSolver goes on without the planner
  // (webapp/go/keep.go); only test/combat-target-save.json, saved before there was one, has it.
  const RULES = 7;
  const resumable = (g) => g.rules === RULES;
  // The lobby's decks, by card set: raised when they change, because a seed deals from the list. The server gets the list
  // before (webapp/decks-before) when the saved game began with it. test_battlesphere.py pins these to the folders.
  const DECKS = { fdn: 3, mh3: 5 };
  const saved = () => JSON.parse(localStorage.getItem(GAME) || 'null');
  const moves = new Map(); // seed -> the latest decisions, which can arrive before the reply that names the seed
  const timed = new Map(); // seed -> when each of them was made, told just before them (the engine's server/host/times.go)
  let current = null;
  const store = (g) => { try { localStorage.setItem(GAME, JSON.stringify(g)); } catch (e) { log('not saved: ' + e.message); } };
  const keep = ({ seed, intents }) => {
    moves.set(seed, intents);
    if (current?.seed !== seed) return;
    if (intents) { endings.delete(current); store(Object.assign(current, { intents, times: timed.get(seed) })); } else finishing = over(current);
  };
  // A finished game goes into the history on this device (history.js), and only then stops being the game in progress.
  const MATCH = 1; // a table here plays one
  const endings = new Map(); // game -> its end being written; gone once the last answer is taken back and the game goes on
  let finishing = Promise.resolve();
  const kept = new Map(); // table -> the game's id in the history, for its lessons
  const unsaved = new Map(); // games the storage refused, by id: tried again when the page comes back into view, and by Settings
  const made = () => ({ engine: self.battlesphereMade?.engine, app: self.battlesphereMade?.app, net: self.battlesphereMade?.nets[settings.set]?.net, botName: self.battlesphereMade?.nets[settings.set]?.name, limit: settings.limit });
  const SHARE = navigator.webdriver ? null : self.battlesphereMade?.share; // a browser driven by a program shares nothing
  const share = gameShare.make({ url: SHARE?.url, ask: SHARE?.askInEU && gameShare.inEU(), fixed: gameShare.noSwitch(), fetch: realFetch, store: localStorage, read: gameHistory.game, log });
  const waiting = new Map(); // asks for a record, by table and match
  const recorded = ({ record, files }) => { waiting.get(record)?.(files); waiting.delete(record); };
  const recordOf = async (table, wanted) => { // the server writes the end a moment after it says that the game is over
    for (let i = 0; i < 120 && wanted(); i++) {
      const files = await new Promise((r) => { waiting.set(table + '/' + MATCH, r); worker.postMessage({ record: table + '/' + MATCH }); });
      if (files.json && JSON.parse(files.json).state === 'finished') return files;
      await new Promise((r) => setTimeout(r, 250));
    }
    return null;
  };
  const put = async (g, about, files) => {
    unsaved.set(about.id, [g, about, files]);
    await gameHistory.add(about, files);
    unsaved.delete(about.id);
    kept.set(g.table, about.id);
    try { share.finished(about.id, g); } catch (e) { log('not shared: ' + e.message); }
    if (saved()?.seed === g.seed) localStorage.removeItem(GAME);
    log('kept in the history');
  };
  const retry = async () => { for (const x of [...unsaved.values()]) await put(...x).catch(() => {}); };
  const over = async (g) => {
    if (endings.has(g)) return;
    const end = {}, wanted = () => endings.get(g) === end;
    endings.set(g, end);
    try {
      const files = await recordOf(g.table, wanted);
      if (!wanted()) return;
      if (!files) {
        if (saved()?.seed === g.seed) localStorage.removeItem(GAME);
        throw new Error('no record of it');
      }
      const id = g.id || g.seed, now = made();
      // What it began with, where that has changed since: the game was resumed after an update or with another time limit.
      const began = g.made && JSON.stringify(g.made) !== JSON.stringify(now) ? { began: g.made } : {};
      // A game the storage refuses stays the game in progress: resumed, it ends again and is kept then.
      await put(g, { id, set: g.set, started: g.started, ended: new Date().toISOString(), decks: g.decks, by: navigator.webdriver ? 'test' : 'person', ...now, ...began }, files);
      navigator.storage?.persist?.().then((yes) => log('storage ' + (yes ? 'is' : 'is not') + ' protected from clearing'), () => {});
    } catch (e) {
      log('not kept in the history: ' + (e?.message || e));
    }
    endings.delete(g);
    if (current === g) current = null;
  };
  // What a search for a turning point says is kept with its game.
  const searches = new Map(); // table and turn -> { game, turn, lesson, wrote, at }
  let writes = Promise.resolve();
  const writeLesson = (s) => {
    if (s.wrote === s.lesson) return;
    s.wrote = s.lesson;
    s.at = Date.now();
    const l = s.lesson; // one after another, so that an earlier part never lands on a later one
    writes = writes.then(() => gameHistory.addLesson(s.game, s.turn, l, { at: new Date().toISOString(), ...made() })).catch((e) => { s.wrote = null; log('lesson not kept: ' + (e?.message || e)); });
  };
  const writeLessons = () => { for (const s of searches.values()) writeLesson(s); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') writeLessons(); else retry(); });
  addEventListener('online', () => { share.ahead(); share.send(); });
  const heard = (table, query, answer) => {
    const game = kept.get(table), turn = +query.get('turn') || 0, key = table + ' ' + turn;
    if (query.has('ready') || query.has('chances') || !game) return;
    const s = searches.get(key) || { game, turn, at: 0 }, old = s.lesson;
    s.lesson = gameHistory.merge(old, answer, +query.get('have') || 0);
    if (!s.lesson || s.lesson === old) return;
    searches.set(key, s);
    // The steps of a better line still being played out come one by one: they are written every few seconds, and when nobody waits for more.
    if (!old || old.state !== s.lesson.state || !s.lesson.more || Date.now() - s.at > 5000) writeLesson(s);
  };
  // The engine takes a concession when it next has a choice for the player, and a page closed before that takes the engine
  // with it. So the page keeps it, before the engine hears of it, and gives it again in the game remade from the save.
  const conceding = (table) => '/api/tables/' + table + '/matches/' + MATCH + '/concede';
  // The server refuses until its seats are up, a moment after the table is made.
  const giveUp = async (table, token) => {
    const to = conceding(table);
    for (let i = 0; i < 100; i++) {
      const r = await engineFetch(new Request(BASE + to, { method: 'POST', headers: { Authorization: 'Bearer ' + token } }), to);
      if (r.ok) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    log('not given up again');
  };
  const concede = (table, req, path) => {
    const g = current?.table === table ? current : null;
    if (g) { g.conceded = true; store(g); }
    return engineFetch(req, path).then((r) => {
      if (g && !r.ok) { delete g.conceded; store(g); }
      return r;
    });
  };
  const tableOf = (reply) => /\/t\/([^/?]+)/.exec(JSON.parse(reply).join)?.[1];
  // The seed is read and written as text: it does not fit a JavaScript number.
  const created = (body, reply) => {
    const seed = /"seed":\s*(\d+)/.exec(reply)?.[1];
    if (!seed) return;
    const request = body.replace(/"seed":\s*\d+\s*,?/, '').replace(/^\s*\{/, '{"seed":' + seed + ',').replace(/,\s*\}$/, '}');
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8); // names the game in the history
    current = { id, started: new Date().toISOString(), made: made(), table: tableOf(reply), rules: RULES, decks: DECKS[settings.set] - before, set: settings.set, seed, body: request, intents: moves.get(seed) || '', times: timed.get(seed), ticket: share.taken(seed) };
    store(current);
  };
  const call = (method, path, body) => new Promise((resolve, reject) => {
    let status, text = '';
    const dec = new TextDecoder();
    send(method, path, { 'Content-Type': 'application/json' }, body, (kind, v) => {
      if (kind === 'head') status = JSON.parse(v).status;
      else if (kind === 'chunk') text += dec.decode(v, { stream: true });
      else if (v || status >= 400) reject(new Error(v || status + ' ' + text));
      else resolve(text);
    });
  });
  const offerGame = () => {
    const g = saved();
    const home = () => { history.replaceState(null, '', BASE + '/'); screen(); };
    // An address inside an earlier game names a table that no longer exists.
    if (!g || g.set !== settings.set || !(g.intents || g.conceded)) return location.pathname.startsWith(BASE + '/t/') ? home() : screen();
    // Its seed deals from the lobby it was made in, so it is never replayed on another one.
    const decks = g.decks || 1, fits = resumable(g), whole = fits && decks === DECKS[g.set] - before;
    if (fits && !whole && decks >= DECKS[g.set] - 1 && !new URLSearchParams(search).has('before')) return location.reload(); // another tab saved it just now
    const done = (fn) => () => { ask.remove(); fn(); };
    const resume = async () => {
      splash('Replaying your game');
      try {
        // There is one bot for a card set, and it may have been replaced since: the server's own is meant.
        g.body = g.body.replace(/"bot_policy":\s*"[^"]*"\s*,?/, '').replace(/,\s*\}$/, '}');
        g.resumed = [...(g.resumed || []), JSON.parse(g.intents || '[]').length]; // from there on its bot has new imagined worlds
        current = g;
        worker.postMessage({ resume: { seed: g.seed, intents: g.intents, times: g.times, before: !!g.noSolver } });
        const reply = await call('POST', '/api/games', g.body), join = JSON.parse(reply).join;
        g.table = tableOf(reply);
        if (g.conceded) giveUp(g.table, new URL(join, location.origin).searchParams.get('token')).catch((e) => log('not given up again: ' + e.message));
        history.replaceState(null, '', BASE + join);
        log('resumed');
        screen();
      } catch (e) {
        log('resume failed: ' + e.message);
        localStorage.removeItem(GAME);
        current = null;
        home();
      }
    };
    const ask = el('div', { id: 'wa-resume' },
      el('h1', { textContent: 'Battlesphere' }),
      el('p', { textContent: whole ? 'You have a game in progress.' : 'Your last game is from an older version and can\'t be resumed.' }),
      whole ? el('button', { className: 'wa-main', textContent: 'Resume game', onclick: done(resume) }) : '',
      el('button', { textContent: whole ? 'Discard it and start again' : 'Start again', onclick: done(() => {
        localStorage.removeItem(GAME);
        if (before) location.assign(BASE + '/'); else home(); // with the lobby as it is now
      }) }));
    // A game given up is not asked about: it is remade to end. Once only: should that not get there (no memory, or the
    // history refuses the game), the next start asks, so that the game can be discarded.
    const show = () => {
      if (g.conceded && whole && !g.remade) { g.remade = true; store(g); return resume(); }
      splash(null); document.body.append(ask);
    };
    if (document.body) show(); else addEventListener('DOMContentLoaded', show);
  };

  // send carries one request to the game server; on(kind, value) receives its reply.
  const send = (method, path, headers, body, on) => {
    const id = nextID++;
    calls.set(id, (kind, v) => { if (kind === 'end') calls.delete(id); on(kind, v); });
    started.then(() => worker.postMessage({ id, method, path, headers: JSON.stringify(headers), body }));
    return () => { calls.delete(id); worker?.postMessage({ abort: id }); };
  };

  const engineFetch = (req, path) => req.text().then((body) => new Promise((resolve, reject) => {
    // The lobby before is for finishing a game begun with it: a new game starts from the lobby as it is now.
    if (before && req.method === 'POST' && path === '/api/games' && !new URLSearchParams(search).has('before')) {
      return Promise.race([finishing, new Promise((r) => setTimeout(r, 3000))]).then(() => {
        localStorage.removeItem(GAME);
        current = null; // the old game runs until the page is left, and must not save itself again
        location.assign(BASE + '/');
      });
    }
    if (req.method === 'POST' && path === '/api/games') body = share.deal(body);
    let out, stop, done = false;
    const stream = new ReadableStream({ start(c) { out = c; }, cancel() { done = true; stop(); } });
    stop = send(req.method, path, Object.fromEntries(req.headers), body, (kind, v) => {
      if (done) return;
      if (kind === 'head') {
        const h = JSON.parse(v);
        if (h.status >= 400 || req.method !== 'GET') log(req.method + ' ' + path.split('?')[0] + ' ' + h.status);
        if (req.method === 'POST' && path === '/api/games' && h.status < 300) {
          const [mine, theirs] = stream.tee();
          new Response(mine).text().then((t) => created(body, t));
          return resolve(new Response(theirs, { status: h.status, headers: h.headers }));
        }
        resolve(new Response([101, 204, 205, 304].includes(h.status) ? null : stream, { status: h.status, headers: h.headers }));
      } else if (kind === 'chunk') out.enqueue(v);
      else {
        done = true;
        if (v) { reject(new TypeError(v)); out.error(new TypeError(v)); } else out.close();
      }
    });
    req.signal.addEventListener('abort', () => {
      if (done) return;
      done = true;
      stop();
      const e = new DOMException('aborted', 'AbortError');
      reject(e);
      out.error(e);
    });
  }));

  // (reseating is declared with the EventSource below; no request is made before this file has run.)
  self.fetch = (input, init) => {
    const req = new Request(input, init);
    const u = new URL(req.url);
    if (u.origin === location.origin && u.pathname.startsWith(BASE + '/')) {
      const p = u.pathname.slice(BASE.length);
      // While the stream reopens under a seat token, subscribes name the old session; the new one resubscribes.
      if (p === '/api/subscribe' && reseating) return Promise.resolve(new Response(null, { status: 204 }));
      const given = /^\/api\/tables\/([^/]+)\/matches\/\d+\/concede$/.exec(p);
      if (given && req.method === 'POST') return concede(given[1], req, p + u.search);
      if (p === '/art/named') return cards.art(u.searchParams.get('exact'));
      if (p === '/art/token') return cards.tokenArt(u.searchParams);
      if (p === '/cards/named') return cards.text(u.searchParams.get('exact'));
      const lesson = /^\/api\/tables\/([^/]+)\/matches\/\d+\/lesson$/.exec(p);
      if (lesson && req.method !== 'GET') writeLessons(); // the search is left
      else if (lesson) {
        return engineFetch(req, p + u.search).then((r) => {
          if (r.ok) r.clone().json().then((a) => heard(lesson[1], u.searchParams, a)).catch(() => {});
          return r;
        });
      }
      if (p.startsWith('/api/') || p === '/healthz') return engineFetch(req, p + u.search);
    }
    return realFetch(req);
  };

  // EventSource, for the server's one event stream.
  const RealEventSource = self.EventSource;
  let reseating = false;
  self.EventSource = class extends EventTarget {
    constructor(url) {
      const u = new URL(url, location.href);
      if (!u.pathname.startsWith(BASE + '/api/')) return new RealEventSource(url);
      super();
      this.path = u.pathname.slice(BASE.length) + u.search;
      this.closed = false;
      this.open();
      streams.add(this);
    }
    open() {
      const dec = new TextDecoder();
      let buf = '';
      this.stop = send('GET', this.path, { Accept: 'text/event-stream' }, '', (kind, v) => {
        if (this.closed) return;
        if (kind === 'chunk') {
          buf += dec.decode(v, { stream: true });
          const blocks = buf.split('\n\n');
          buf = blocks.pop();
          for (const b of blocks) {
            let type = 'message';
            const data = [];
            for (const line of b.split('\n')) {
              if (line.startsWith('event:')) type = line.slice(6).trim();
              else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
            }
            if (type === 'hello') reseating = false;
            if (data.length) this.dispatchEvent(new MessageEvent(type, { data: data.join('\n') }));
          }
        } else if (kind === 'end') {
          this.dispatchEvent(new Event('error'));
          setTimeout(() => this.closed || this.open(), 1000);
        }
      });
    }
    close() { this.closed = true; this.stop(); streams.delete(this); }
    // A seated player's stream names the seat's token. Joining a game does not reload the page, so the stream is
    // reopened under the new token; the screen sees a new hello and subscribes again.
    reseat(token) {
      const u = new URL(this.path, location.origin);
      if (u.searchParams.get('token') === token) return;
      u.searchParams.set('token', token);
      this.path = u.pathname + u.search;
      this.stop();
      reseating = true;
      this.open();
    }
  };
  const streams = new Set();
  const push = history.pushState.bind(history);
  history.pushState = (state, title, url) => {
    push(state, title, url);
    const token = new URLSearchParams(location.search).get('token');
    if (token) for (const es of streams) es.reseat(token);
  };

  // ---- card records and images (Scryfall) ----
  const cards = (() => {
    const API = 'https://api.scryfall.com';
    const dbp = new Promise((res, rej) => {
      const r = indexedDB.open('webapp', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('cards');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const db = async (mode, fn) => {
      const t = (await dbp).transaction('cards', mode);
      const r = fn(t.objectStore('cards'));
      return new Promise((res, rej) => { t.oncomplete = () => res(r?.result); t.onerror = t.onabort = () => rej(t.error); });
    };
    // Scryfall's limit for these lookups is two a second; every call goes through this queue.
    let queue = Promise.resolve();
    const api = (url, init) => {
      const p = queue.then(async () => {
        const r = await realFetch(url, init);
        if (r.status === 429) await new Promise((z) => setTimeout(z, 30000));
        return r;
      });
      queue = p.catch(() => {}).then(() => new Promise((z) => setTimeout(z, 550)));
      return p;
    };
    const { VERSION, slim, facts, faceOf } = self.webappFacts;
    const matches = (c, name) => c.name === name || !!faceOf(c, name);

    // Names asked for close together are looked up in one request (75 at most).
    let want = new Map(), timer;
    const flush = async () => {
      const batch = [...want].slice(0, 75);
      for (const [n] of batch) want.delete(n);
      if (want.size) timer = setTimeout(flush, 0); else timer = 0;
      try {
        const r = await api(API + '/cards/collection', { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ identifiers: batch.map(([n]) => ({ name: n.split(' // ')[0] })) }) });
        if (!r.ok) throw new Error('Scryfall ' + r.status);
        const found = (await r.json()).data.map(slim);
        for (const [name, w] of batch) {
          const c = found.find((x) => x.name === name) || found.find((x) => matches(x, name)) || null;
          if (c) await db('readwrite', (s) => {
            s.put(c, name);
            // Its other parts too: a card can turn over, or its adventure be cast, while the phone is offline.
            for (const f of c.card_faces || []) if (f.name !== name) s.get(f.name).onsuccess = (e) => { if (!(e.target.result?.v >= VERSION)) s.put(c, f.name); };
          }).catch((e) => log('card not kept: ' + e?.message));
          w.res(c);
        }
      } catch (e) {
        log('card lookup: ' + e.message);
        for (const [, w] of batch) w.rej(e);
      }
    };
    // A record that an earlier version of the app stored is asked for again. It serves without a connection, and when
    // the answer takes longer than wait.
    const record = async (name, wait) => {
      const hit = await stored(name);
      if (hit?.v >= VERSION) return hit;
      const slow = new Promise((r) => { if (hit && wait) setTimeout(r, wait, hit); });
      try { return await Promise.race([ask(name), slow]) || hit; } catch (e) { if (hit) return hit; throw e; }
    };
    const stored = (name) => db('readonly', (s) => s.get(name));
    const ask = (name) => {
      let w = want.get(name);
      if (!w) {
        w = {};
        w.p = new Promise((res, rej) => Object.assign(w, { res, rej }));
        want.set(name, w);
        timer ||= setTimeout(flush, 100);
      }
      return w.p;
    };
    const token = async (q) => {
      const name = (q.get('exact') || '').replace(/ Token$/, ''), pt = q.get('ppt') || q.get('pt') || '';
      const key = 'token ' + name + ' ' + pt;
      const hit = await db('readonly', (s) => s.get(key));
      if (hit) return hit;
      const r = await api(API + '/cards/search?q=' + encodeURIComponent('!"' + name + '" is:token'), { headers: { Accept: 'application/json' } });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('Scryfall ' + r.status);
      const all = (await r.json()).data;
      const c = slim(all.find((x) => x.power + '/' + x.toughness === pt) || all[0]);
      await db('readwrite', (s) => s.put(c, key));
      return c;
    };

    const json = (v, headers) => new Response(JSON.stringify(v), { headers: { 'Content-Type': 'application/json', ...headers } });
    const none = (status) => new Response('', { status });
    const local = (u) => u && '/art/img/' + encodeURIComponent(u);
    // A picture is named to the screen only once the phone holds it; otherwise the screen draws its own text card (a
    // failure is not remembered, so it asks again later).
    const images = async (c, name) => {
      const face = faceOf(c, name);
      const i = c.image_uris || face?.image_uris || c.card_faces?.[0]?.image_uris;
      if (!i?.art_crop) return none(404);
      const r = await realFetch(BASE + local(i.art_crop));
      if (!r.ok) throw new Error('image ' + r.status);
      return json({ name, image_uris: { art_crop: local(i.art_crop) } });
    };
    const answer = async (name, look, give) => {
      try {
        const c = await look();
        return c ? await give(c) : none(404);
      } catch (e) {
        log('card picture: ' + name + ': ' + e.message); // so a copied log says why a card stood blank
        return none(502);
      }
    };
    return {
      art: (name) => answer(name, async () => await stored(name) || record(name), // any version of a record has the picture
        (c) => images(c, name)),
      tokenArt: (q) => answer(q.get('exact'), () => token(q), (c) => images(c, q.get('exact'))),
      text: (name) => answer(name, () => record(name, 2000), async (c) => {
        const melded = c.melded && await record(c.melded, 2000).catch(() => null);
        const whole = c.v >= VERSION && (!c.melded || melded?.v >= VERSION);
        return json(facts(c, name, melded), whole ? {} : { 'X-Gorge-Stale': '1' }); // shown now, asked for again later
      }),
      // downloadAll fetches the records and images of every card in the lobby's decks, so games work offline.
      async downloadAll(progress) {
        const decks = await (await self.fetch(BASE + '/api/decks')).json();
        const list = Array.isArray(decks) ? decks : decks.decks;
        const names = new Set();
        const m = await (await realFetch(BASE + '/data/' + settings.set + '-names.json')).json();
        for (const n of m) names.add(n);
        log('download: ' + names.size + ' cards in ' + list.length + ' decks');
        let done = 0, missed = 0;
        const all = [...names];
        for (let i = 0; i < all.length; i += 6) {
          await Promise.all(all.slice(i, i + 6).map(async (name) => {
            try {
              const c = await record(name);
              if (c?.melded && !all.includes(c.melded)) all.push(c.melded);
              const uris = c?.image_uris ? [c.image_uris] : (c?.card_faces || []).map((f) => f.image_uris).filter(Boolean);
              if (!uris.length) missed++;
              for (const u of uris.map((x) => x.art_crop).filter(Boolean)) {
                const r = await realFetch(BASE + '/art/img/' + encodeURIComponent(u));
                if (!r.ok) throw new Error('image ' + r.status);
              }
            } catch (e) {
              missed++;
              log('download ' + name + ': ' + e.message);
            }
            progress(++done, all.length, missed);
          }));
        }
      },
    };
  })();

  // ---- loading screen and settings ----
  let splashEl, pending = 'Starting';
  let broken = false; // after a failure its message stays
  const splash = (text) => {
    if (broken && text !== pending) return;
    pending = text;
    if (text) watching(text);
    if (!splashEl) return;
    splashEl.hidden = text === null;
    splashEl.querySelector('p').textContent = text || '';
  };
  const SHARED = 'Sent after each game: both decks, every move (undone ones too), the result, the bot\'s time limit, how far into the game each choice was made and whether auto mode made it, where the game was resumed, and the versions of game and bot. Used only to improve the bot: '
    + 'to find its mistakes and see how often it wins. No name, account, device number or time of day. Cloudflare stores the games and sees your IP address as they arrive; '
    + 'we don\'t keep it. Games are deleted within a year. Those with a pasted decklist, and those from before the notice, are not sent.';
  let tell = () => {}; // the notice that games are shared, in the lobby until it is answered
  const draw = () => {
    splashEl = el('div', { id: 'wa-splash' }, el('h1', { textContent: 'Battlesphere' }), el('p', {}));
    splash(pending);
    const select = (label, options, value, on) => {
      const s = el('select', {}, ...options.map(([v, t]) => el('option', { value: v, textContent: t })));
      s.value = value;
      s.onchange = () => on(s.value);
      return el('label', {}, label, s);
    };
    const got = el('p', { className: 'wa-note' });
    const text = el('textarea', { readOnly: true, rows: 8, hidden: true });
    const copy = el('button', { textContent: 'Copy log' });
    copy.onclick = async () => {
      text.value = report();
      text.hidden = false;
      try { await navigator.clipboard.writeText(text.value); copy.textContent = 'Copied'; }
      catch (_) { text.select(); copy.textContent = 'Select the text below and copy it'; }
    };
    const dl = el('button', { textContent: 'Download card images for offline play' });
    dl.onclick = async () => {
      dl.disabled = true;
      let lock;
      try { lock = await navigator.wakeLock?.request('screen'); } catch (_) {}
      try {
        await navigator.storage?.persist?.();
        await cards.downloadAll((n, of, missed) => { got.textContent = n + ' of ' + of + ' cards' + (missed ? ', ' + missed + ' missed (tap again later)' : ''); });
      } catch (e) {
        got.textContent = 'Stopped: ' + e.message;
      }
      dl.disabled = false;
      lock?.release();
    };
    const send = el('button', { textContent: 'Export games' });
    let file = null; // made, and waiting for a second tap: a phone shares only right after one
    send.onclick = async () => {
      send.disabled = true;
      try {
        file ||= new File(await gameHistory.file(), 'battlesphere-games-' + new Date().toISOString().slice(0, 10) + '.json', { type: 'application/json' });
        if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
        else {
          const a = el('a', { href: URL.createObjectURL(file), download: file.name });
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        }
      } catch (e) {
        if (e.name === 'NotAllowedError') { send.disabled = false; send.textContent = 'Share the file'; return; }
        if (e.name !== 'AbortError') { got.textContent = 'Export failed: ' + e.message; log('export failed: ' + e.message); }
      }
      file = null;
      countGames();
    };
    const choice = share.choice();
    const sharing = !SHARE?.url ? [] : [
      choice ? select('Share finished games', [['on', 'on'], ['off', 'off']], share.on() ? 'on' : 'off', (v) => { share.set(v === 'on'); notice.remove(); share.ahead(); })
        : el('p', { textContent: 'Finished games are shared' }),
      el('p', { className: 'wa-note', id: 'wa-shared', textContent: SHARED })];
    const notice = el('div', { id: 'wa-notice', role: 'status' },
      el('p', { textContent: (share.first ? 'Share your finished games to improve the bot?' : 'Your finished games are now shared to improve the bot:') + (share.first ? ' Decks' : ' decks') + ', moves and result. No name or account.' }),
      ...[['Details', () => show(true)], ...(choice ? [['Don\'t share', () => answer(false)]] : []), [share.first ? 'Share' : 'OK', () => answer(true)]].map(([t, fn]) => el('button', { textContent: t, onclick: fn })));
    const answer = (yes) => { share.set(yes); notice.remove(); if (choice && sharing[0]) sharing[0].querySelector('select').value = yes ? 'on' : 'off'; };
    tell = () => {
      if (!share.asks()) return;
      document.body.append(notice);
      new IntersectionObserver((seen, o) => { if (seen.some((x) => x.isIntersecting)) { o.disconnect(); share.seen(); } }).observe(notice);
    };
    const refused = el('p', { className: 'wa-note', role: 'status' });
    const countGames = () => gameHistory.count().then((n) => {
      send.textContent = 'Export games (' + n + ')';
      send.disabled = !n;
    }, (e) => { send.disabled = true; log('no history: ' + (e?.message || e)); }).then(() => {
      refused.textContent = unsaved.size ? unsaved.size + ' not saved: the browser\'s storage refused. Trying again.' : '';
    });
    const tester = (name, run) => el('button', { textContent: name, onclick: async (e) => {
      const test = e.currentTarget;
      test.disabled = true;
      let lock;
      try { lock = await navigator.wakeLock?.request('screen'); } catch (_) {}
      try {
        await run((s) => { got.textContent = s; });
        got.textContent = 'Done. Tap Copy log and send it.';
      } catch (e) {
        log(name + ' failed: ' + e.message);
        got.textContent = 'The test stopped: ' + e.message + '. Tap Copy log and send it.';
      }
      test.disabled = false;
      lock?.release();
    } });
    const shut = el('button', { id: 'wa-shut', textContent: '✕', ariaLabel: 'Close settings', onclick: () => show(false) });
    const panel = el('div', { id: 'wa-panel', hidden: true },
      el('header', {}, el('h2', { textContent: 'Settings' }), shut),
      select('Cards', [['fdn', 'Foundations'], ['mh3', 'Modern Horizons 3']], settings.set, (v) => { settings.set = v; save(); location.assign(BASE + '/'); }),
      select('Bot time limit per move', [['0', 'none (full strength)'], ['10', '10 seconds'], ['20', '20 seconds'], ['5', '5 seconds']], String(settings.limit), (v) => { settings.limit = +v; save(); location.assign(BASE + '/'); }),
      select('Second engine', [['on', 'on (faster)'], ['off', 'off (less memory)']], settings.second, (v) => { settings.second = v; save(); location.assign(BASE + '/'); }),
      el('p', { className: 'wa-note', textContent: 'The second engine uses another core for the same moves. It turns itself off if the page runs out of memory.' }),
      el('p', { className: 'wa-note', textContent: 'A time limit makes the bot weaker by an amount not yet measured. Changing a setting reloads the app; changing the first two ends the current game.' }),
      ...sharing, send, refused, dl, tester('Speed test (2 to 3 minutes)', speedTest), tester('Turning point test (up to 10 minutes)', async (say) => { await lessonTest(say); await lessonTest(say, 'none'); }), got, copy, text,
      el('p', { className: 'wa-note', textContent: 'Unofficial fan content, not approved or endorsed by Wizards of the Coast. Card images and text come from Scryfall. Portions of the materials used are property of Wizards of the Coast.' }));
    const gear = el('button', { id: 'wa-gear', textContent: (settings.set === 'mh3' ? 'Modern Horizons 3' : 'Foundations') + ' ⚙', ariaLabel: 'App settings' });
    gear.dataset.appSettings = ''; // the game's own menu finds the button by this and offers it there
    const show = (on) => { panel.hidden = !on; if (on) { file = null; retry().then(countGames); } };
    gear.onclick = () => show(panel.hidden);
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { show(false); e.stopPropagation(); } }, true);
    addEventListener('pointerdown', (e) => { if (!panel.hidden && !panel.contains(e.target) && e.target !== gear) show(false); }, true);
    document.body.append(splashEl, panel, gear);
  };
  addEventListener('DOMContentLoaded', draw);
  const query = new URLSearchParams(search);
  if (query.get('set') === 'fdn' || query.get('set') === 'mh3') { settings.set = query.get('set'); save(); }
  boot().catch((e) => fail(e.message));
  if (query.has('speedtest') || query.has('lessontest') || query.has('parity')) auto(query);
})();
