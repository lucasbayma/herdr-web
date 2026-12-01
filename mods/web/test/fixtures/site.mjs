import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SITE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "site");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".txt": "text/plain" };

// One second of silence, 8 kHz mono 16-bit PCM: what audio.html loops. Test Chrome runs without
// --mute-audio, so any real tone would play on the host's speakers; silence still counts as audible
// to the registry (playing, not muted, volume > 0).
function toneWav() {
  const rate = 8000;
  const pcm = Buffer.alloc(rate * 2); // zero samples
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16); // fmt chunk size
  head.writeUInt16LE(1, 20); // PCM
  head.writeUInt16LE(1, 22); // mono
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28); // byte rate
  head.writeUInt16LE(2, 32); // block align
  head.writeUInt16LE(16, 34); // bits per sample
  head.write("data", 36);
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

/**
 * Serves test/fixtures/site/ on 127.0.0.1 (port 0) plus /download/file.txt, /tone.wav and /ua-report
 * (an empty answer: what a page reports is in its query). Closed in t.after.
 */
export async function startSite(t) {
  const requests = []; // {path, query, headers} of every request, in order
  const server = http.createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, "http://x");
    requests.push({ path: pathname, query: Object.fromEntries(searchParams), headers: req.headers });
    if (pathname === "/ua-report") {
      res.writeHead(204).end();
      return;
    }
    if (pathname === "/download/file.txt") {
      res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="file.txt"' });
      res.end("hello");
      return;
    }
    if (pathname === "/tone.wav") {
      res.writeHead(200, { "content-type": "audio/wav" });
      res.end(toneWav());
      return;
    }
    const file = path.join(SITE_DIR, path.normalize(pathname === "/" ? "/index.html" : pathname));
    if (!file.startsWith(SITE_DIR + path.sep)) { res.writeHead(403).end(); return; }
    try {
      const body = await fs.readFile(file);
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404).end("not found");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const { port } = server.address();
  return { requests, url: (p = "/") => `http://127.0.0.1:${port}${p}` };
}
