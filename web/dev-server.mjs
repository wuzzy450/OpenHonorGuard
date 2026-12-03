// Dependency-free dev server for the KHG web port.
//
//   node web/dev-server.mjs [port]
//
// Serves:
//   /                -> web/app              (shell: index.html, main.js)
//   /dist/*          -> web/app/dist         (khg.js, khg.wasm)
//   /gamedata/*      -> the game folder      (read-only, dev only)
//   /gamedata/index.json -> list of loadable files, so the page can mount them
//
// The /gamedata route exists only to exercise the port locally: the shipped
// shell uses the File System Access API and never uploads anything.

import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const APP = path.join(HERE, 'app');
const PORT = Number(process.argv[2] ?? 8099);

const DIRS = ['System', 'Maps', 'Textures', 'Sounds', 'Music'];
// Packages and config the engine needs; AVIs are deliberately excluded for now.
const EXT = /\.(u|utx|unr|uax|umx|int|ini)$/i;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.css': 'text/css; charset=utf-8',
  // transcoded cutscenes (web/tools/transcode-movies.mjs); media needs a real
  // type or the browser will not decode it
  '.mp4': 'video/mp4',
  '.m4a': 'audio/mp4',
};

function send(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

function safeJoin(base, rel) {
  const p = path.resolve(base, rel);
  return p.startsWith(base) ? p : null;
}

async function listGameData() {
  const files = [];
  for (const dir of DIRS) {
    const abs = path.join(ROOT, dir);
    let entries;
    try {
      entries = await readdir(abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isFile() || !EXT.test(e.name)) continue;
      const rel = `${dir}/${e.name}`;
      const st = await stat(path.join(abs, e.name));
      files.push({ path: rel, size: st.size });
    }
  }
  return files;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  let pathname = decodeURIComponent(url.pathname);

  if (pathname === '/gamedata/index.json') {
    const files = await listGameData();
    return send(res, 200, JSON.stringify(files), MIME['.json']);
  }

  if (pathname.startsWith('/gamedata/')) {
    const rel = pathname.slice('/gamedata/'.length);
    const file = safeJoin(ROOT, rel);
    if (!file) return send(res, 403, 'forbidden');
    try {
      const st = await stat(file);
      if (!st.isFile()) return send(res, 404, 'not found');
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': st.size,
        'Cache-Control': 'no-store',
      });
      return createReadStream(file).pipe(res);
    } catch {
      return send(res, 404, 'not found');
    }
  }

  if (pathname.startsWith('/dist/')) {
    const rel = pathname.slice('/dist/'.length);
    const file = safeJoin(path.join(APP, 'dist'), rel);
    if (!file) return send(res, 403, 'forbidden');
    try {
      const st = await stat(file);
      if (!st.isFile()) return send(res, 404, 'not found');
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
        'Content-Length': st.size,
        'Cache-Control': 'no-store',
      });
      return createReadStream(file).pipe(res);
    } catch {
      return send(res, 404, 'not found');
    }
  }

  if (pathname === '/') pathname = '/index.html';
  const file = safeJoin(APP, pathname.slice(1));
  if (!file) return send(res, 403, 'forbidden');
  try {
    const st = await stat(file);
    if (!st.isFile()) return send(res, 404, 'not found');
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-store',
    });
    return createReadStream(file).pipe(res);
  } catch {
    return send(res, 404, 'not found');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`KHG web dev server: http://127.0.0.1:${PORT}/  (dev data: /?dev)`);
});
