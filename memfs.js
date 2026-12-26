// A small in-memory file system with the parts of Node's fs that Go's js/wasm runtime calls. The data bundles are
// mounted read-only (their files are slices of the downloaded parts); anything the game server writes is kept here too.
'use strict';
function memfs(print) {
  const files = new Map(), dirs = new Map([['/', new Set()]]), fds = new Map();
  let next = 10, line = '';
  const dec = new TextDecoder();
  const err = (code) => Object.assign(new Error(code), { code });
  const norm = (p) => { const out = []; for (const s of p.split('/')) if (s === '..') out.pop(); else if (s && s !== '.') out.push(s); return '/' + out.join('/'); };
  const parent = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
  const base = (p) => p.slice(p.lastIndexOf('/') + 1);
  const mkdirs = (p) => { if (dirs.has(p)) return; mkdirs(parent(p)); dirs.set(p, new Set()); dirs.get(parent(p)).add(base(p)); };
  // Mounted files all have the time of the mount: the program refuses compiled cards older than any file they came from.
  const mounted = Date.now();
  const put = (p, data, mtime = mounted) => { mkdirs(parent(p)); files.set(p, { data, size: data.length, mtime }); dirs.get(parent(p)).add(base(p)); };
  // blank is a file with a size and nothing in it, for one that the program only looks at from outside (pack.py).
  const blank = (p, size) => { put(p, new Uint8Array(0)); files.get(p).size = size; };
  const drop = (gone) => { for (const p of [...files.keys()]) if (gone(p)) { files.delete(p); dirs.get(parent(p)).delete(base(p)); } };
  const stat = (p) => {
    const f = files.get(p), d = dirs.has(p);
    if (!f && !d) return null;
    const size = f ? f.size : 0, t = f ? f.mtime : 0;
    return { isDirectory: () => d, dev: 1, ino: 1, mode: d ? 0o40755 : 0o100644, nlink: 1, uid: 0, gid: 0, rdev: 0, size, blksize: 4096, blocks: Math.ceil(size / 512), atimeMs: t, mtimeMs: t, ctimeMs: t };
  };
  const resize = (f, n) => {
    if (n > f.data.length) { const d = new Uint8Array(Math.max(n, f.data.length * 2, 256)); d.set(f.data.subarray(0, f.size)); f.data = d; }
    else if (n > f.size) f.data.fill(0, f.size, n);
  };
  const out = (b) => { line += dec.decode(b, { stream: true }); const l = line.split('\n'); line = l.pop(); for (const x of l) print(x); };
  const statPath = (p, cb) => { const s = stat(norm(p)); s ? cb(null, s) : cb(err('ENOENT')); };
  const handle = (fd, cb) => { const h = fds.get(fd); if (!h) cb(err('EBADF')); return h; };
  const C = { O_WRONLY: 1, O_RDWR: 2, O_CREAT: 64, O_EXCL: 128, O_TRUNC: 512, O_APPEND: 1024, O_DIRECTORY: 65536 };
  const fs = {
    constants: C,
    writeSync(fd, b) { out(b); return b.length; },
    write(fd, b, off, n, pos, cb) {
      if (fd <= 2) { out(b.subarray(off, off + n)); return cb(null, n); }
      const h = handle(fd, cb); if (!h) return;
      const f = files.get(h.p); if (!f) return cb(err('EBADF'));
      const at = h.append ? f.size : pos === null ? h.pos : pos;
      resize(f, at + n); f.data.set(b.subarray(off, off + n), at); f.size = Math.max(f.size, at + n); f.mtime = Date.now();
      if (pos === null) h.pos = at + n;
      cb(null, n);
    },
    open(p, flags, mode, cb) {
      p = norm(p);
      const f = files.get(p), d = dirs.has(p);
      if (!f && !d) { if (!(flags & C.O_CREAT)) return cb(err('ENOENT')); if (!dirs.has(parent(p))) return cb(err('ENOENT')); put(p, new Uint8Array(0), Date.now()); }
      else if (flags & C.O_CREAT && flags & C.O_EXCL) return cb(err('EEXIST'));
      else if (f && flags & C.O_TRUNC) { f.data = new Uint8Array(0); f.size = 0; f.mtime = Date.now(); }
      fds.set(next, { p, pos: 0, append: !!(flags & C.O_APPEND) });
      cb(null, next++);
    },
    read(fd, buf, off, n, pos, cb) {
      const h = handle(fd, cb); if (!h) return;
      const f = files.get(h.p); if (!f) return cb(err('EBADF'));
      const at = pos === null ? h.pos : pos, c = f.data.subarray(at, Math.min(at + n, f.size));
      buf.set(c, off);
      if (pos === null) h.pos = at + c.length;
      cb(null, c.length);
    },
    close(fd, cb) { fds.delete(fd); cb(null); },
    fsync(fd, cb) { cb(null); },
    fstat(fd, cb) { const h = handle(fd, cb); if (h) statPath(h.p, cb); },
    stat: statPath,
    lstat: statPath,
    readdir(p, cb) { const d = dirs.get(norm(p)); d ? cb(null, [...d]) : cb(err('ENOENT')); },
    mkdir(p, perm, cb) { p = norm(p); if (dirs.has(p) || files.has(p)) return cb(err('EEXIST')); if (!dirs.has(parent(p))) return cb(err('ENOENT')); mkdirs(p); cb(null); },
    rmdir(p, cb) { p = norm(p); const d = dirs.get(p); if (!d) return cb(err('ENOENT')); if (d.size) return cb(err('ENOTEMPTY')); dirs.delete(p); dirs.get(parent(p)).delete(base(p)); cb(null); },
    unlink(p, cb) { p = norm(p); if (!files.delete(p)) return cb(err('ENOENT')); dirs.get(parent(p)).delete(base(p)); cb(null); },
    rename(a, b, cb) {
      a = norm(a); b = norm(b);
      const f = files.get(a);
      if (!f) return cb(err(dirs.has(a) ? 'ENOSYS' : 'ENOENT'));
      if (!dirs.has(parent(b))) return cb(err('ENOENT'));
      files.delete(a); dirs.get(parent(a)).delete(base(a)); files.set(b, f); dirs.get(parent(b)).add(base(b)); cb(null);
    },
    ftruncate(fd, n, cb) { const h = handle(fd, cb); if (h) fs.truncate(h.p, n, cb); },
    truncate(p, n, cb) { const f = files.get(norm(p)); if (!f) return cb(err('ENOENT')); resize(f, n); f.size = n; cb(null); },
  };
  for (const k of ['chmod', 'fchmod', 'chown', 'fchown', 'lchown', 'utimes']) fs[k] = (...a) => a[a.length - 1](null);
  for (const k of ['readlink', 'link', 'symlink']) fs[k] = (...a) => a[a.length - 1](err('ENOSYS'));
  // read is a file as text, for the page; undefined when there is none.
  const read = (p) => { const f = files.get(p); return f && new TextDecoder().decode(f.data.subarray(0, f.size)); };
  return { fs, put, blank, mkdirs, drop, read };
}
if (typeof module !== 'undefined') module.exports = { memfs };
