import {workerEnvironment} from './worker-environment.mjs';
// The browser supplies bounded, already-decoded grayscale pixels from one selected frame.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const occupied = new WeakSet();
const problem = (status, code, message) => Object.assign(new Error(message), { status, code });

export async function perceptionRoute(req, res, url, config, sendJson) {
  if (req.method === 'GET' && url.pathname === '/api/perception/status') {
    let available = false;
    try {
      const result = await run('tesseract', ['--list-langs'], { timeout: 3000, maxBuffer: 32768 });
      available = result.stdout.split(/\r?\n/).includes('eng');
    } catch {}
    return sendJson(res, 200, { engine: 'Tesseract', language: 'eng', available });
  }
  if (req.method !== 'POST' || url.pathname !== '/api/perception/read-text') throw problem(404, 'not_found', 'Unknown perception route.');
  const width = Number(req.headers['x-frame-width']), height = Number(req.headers['x-frame-height']);
  const revision = req.headers['x-frame-revision'];
  if (req.headers['content-type'] !== 'application/octet-stream' || !/^\d{1,12}$/.test(revision || '') ||
      ![width,height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 1920)) {
    throw problem(400, 'invalid_frame', 'Supply one grayscale frame up to 1920 pixels per side.');
  }
  const size = width * height;
  if (req.headers['content-length'] !== undefined && Number(req.headers['content-length']) !== size)
    throw problem(400, 'invalid_frame', 'Frame length does not match its dimensions.');
  if (occupied.has(config)) throw problem(429, 'reader_busy', 'Another frame is being read. Try again shortly.');
  occupied.add(config);
  try {
    const pixels = Buffer.alloc(size);
    let offset = 0;
    const uploadDeadline = setTimeout(() => req.destroy(), 15000);
    try {
      for await (const part of req) {
        if (offset + part.length > size) throw problem(413, 'frame_too_large', 'Frame exceeds its declared size.');
        part.copy(pixels, offset);
        offset += part.length;
      }
    } finally { clearTimeout(uploadDeadline); }
    if (offset !== size) throw problem(400, 'invalid_frame', 'Frame is incomplete.');
    if (res.destroyed) return;
    const text = await readText(pixels, width, height, res);
    if (!res.destroyed) sendJson(res, 200, { revision, text, engine: 'Tesseract', language: 'eng' });
  } finally { occupied.delete(config); }
}

function readText(pixels, width, height, res) {
  return new Promise((resolve,reject) => {
    const proc = spawn('tesseract', ['stdin','stdout','-l','eng','--psm','11'],
      { stdio: ['pipe','pipe','ignore'], env: { ...workerEnvironment(), OMP_THREAD_LIMIT: '1' } });
    const chunks = [];
    let total = 0, problemDuringRead;
    const stop = (reason) => { problemDuringRead ??= reason; proc.kill('SIGKILL'); };
    const disconnect = () => stop(problem(499,'cancelled','Frame read cancelled.'));
    const deadline = setTimeout(() => stop(problem(504,'ocr_timeout','Frame recognition timed out.')), 20000);
    res.once('close', disconnect);
    proc.once('error', () => { problemDuringRead = problem(503,'ocr_unavailable','Install Tesseract with English language data on the JARVIS host.'); });
    proc.stdout.on('data', chunk => {
      total += chunk.length;
      if (total > 65536) return stop(problem(413,'ocr_output_limit','Select a smaller region of the document.'));
      chunks.push(chunk);
    });
    proc.stdin.on('error', () => {}); // close reports an unavailable reader or rejected image.
    proc.once('close', code => {
      clearTimeout(deadline);
      res.off('close', disconnect);
      if (problemDuringRead) return reject(problemDuringRead);
      if (code !== 0) return reject(problem(503,'ocr_unavailable','Check Tesseract and its English language data on the JARVIS host.'));
      resolve(Buffer.concat(chunks).toString('utf8').trim());
    });
    proc.stdin.write('P5\n' + width + ' ' + height + '\n255\n');
    proc.stdin.end(pixels);
  });
}
