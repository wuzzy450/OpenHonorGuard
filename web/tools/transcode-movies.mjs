#!/usr/bin/env node
// Transcode the user's cutscenes from AVI to something a browser can play.
//
// KHG's 35 movies ship as AVI, and no browser can play that container at all
// (the original codec was Indeo 5; the retail install on this machine already
// re-encoded them to Cinepak, which browsers cannot decode either). So the port
// converts them once, locally, into H.264 + AAC MP4 — the format every Chromium
// build decodes natively — and plays those instead.
//
// Legal: this script is tooling. The output stays on the user's own disk next to
// their own game data and must never be committed or shipped; see NEXT_STEPS.md
// §9. The port ships the converter, not the movies.
//
// Usage:
//   node web/tools/transcode-movies.mjs [--in Avi] [--out web/app/movies] [--force]
//
// ffmpeg is taken from $FFMPEG, from PATH, or from the local npm install used
// during development (web/tools/node_modules/@ffmpeg-installer/win32-x64).

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, mkdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const IN_DIR = path.resolve(ROOT, arg('in', 'Avi'));
const OUT_DIR = path.resolve(ROOT, arg('out', path.join('web', 'app', 'movies')));
const FORCE = process.argv.includes('--force');

function findFfmpeg() {
  if (process.env.FFMPEG) return process.env.FFMPEG;
  const local = path.join(
    HERE, 'node_modules', '@ffmpeg-installer', 'win32-x64', 'ffmpeg.exe');
  if (existsSync(local)) return local;
  return 'ffmpeg'; // PATH
}

const FFMPEG = findFfmpeg();

// The comm-frame clips are small and the briefings are long, so a single
// profile suits them all: keep the source resolution and 15 fps (the source is
// already 15 fps; forcing it keeps the frame timing exact), CRF 20 is visually
// transparent on this material.
const encodeArgs = (src, dst) => [
  '-hide_banner', '-loglevel', 'error', '-y',
  '-i', src,
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
  '-r', '15',
  '-c:a', 'aac', '-b:a', '96k',
  '-movflags', '+faststart',
  dst,
];

async function newer(src, dst) {
  try {
    const [a, b] = await Promise.all([stat(src), stat(dst)]);
    return a.mtimeMs <= b.mtimeMs;
  } catch {
    return false;
  }
}

async function main() {
  if (!existsSync(IN_DIR)) {
    console.error(`no cutscene folder: ${IN_DIR}`);
    console.error('pass --in <folder containing the game\'s .avi files>');
    process.exit(1);
  }
  await mkdir(OUT_DIR, { recursive: true });

  const files = (await readdir(IN_DIR)).filter((f) => /\.avi$/i.test(f)).sort();
  if (!files.length) {
    console.error(`no .avi files in ${IN_DIR}`);
    process.exit(1);
  }

  console.log(`ffmpeg:  ${FFMPEG}`);
  console.log(`source:  ${IN_DIR}`);
  console.log(`output:  ${OUT_DIR}`);
  console.log(`${files.length} clip(s)\n`);

  let done = 0, skipped = 0, failed = 0;
  for (const file of files) {
    const src = path.join(IN_DIR, file);
    const dst = path.join(OUT_DIR, file.replace(/\.avi$/i, '.mp4'));
    if (!FORCE && (await newer(src, dst))) {
      skipped++;
      continue;
    }
    process.stdout.write(`  ${file} … `);
    try {
      await run(FFMPEG, encodeArgs(src, dst), { maxBuffer: 1 << 24 });
      done++;
      console.log('ok');
    } catch (err) {
      failed++;
      console.log('FAILED');
      const msg = (err.stderr || err.message || '').toString().trim();
      if (msg) console.log(`    ${msg.split('\n').slice(-3).join('\n    ')}`);
    }
  }

  console.log(`\nconverted ${done}, up to date ${skipped}, failed ${failed}`);
  if (failed) process.exit(1);
}

main();
