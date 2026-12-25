import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const DICT_ROOT = path.resolve(__dirname, 'public/dict');
const AUDIO_CACHE = path.resolve(__dirname, '.audio_cache');
const NOVEL_ROOT = process.env.LEXIREAD_LOCAL_NOVEL_DIR || '';

function readBuffer(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readBody(req: IncomingMessage): Promise<string> {
  return (await readBuffer(req)).toString('utf-8');
}

function sendJson(res: ServerResponse, status: number, data: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

function isAllowedMinerUHost(targetUrl: string): boolean {
  try {
    const h = new URL(targetUrl).hostname.toLowerCase();
    return (
      h === 'mineru.net' ||
      h.endsWith('.mineru.net') ||
      h.endsWith('.aliyuncs.com') ||
      h.endsWith('.openxlab.org.cn')
    );
  } catch {
    return false;
  }
}

function lexireadLocalBackend(): Plugin {
  fs.mkdirSync(AUDIO_CACHE, { recursive: true });

  return {
    name: 'lexiread-local-backend',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url || '/';
        const u = new URL(rawUrl, 'http://localhost');
        const pathname = u.pathname;

        // 1. Serve bundled offline Kaoyan dictionary JSONs
        if (pathname.startsWith('/dict/')) {
          const rel = pathname.slice('/dict/'.length);
          if (rel.includes('..')) {
            res.statusCode = 400;
            res.end('Bad path');
            return;
          }
          const target = path.join(DICT_ROOT, rel);
          if (fs.existsSync(target) && fs.statSync(target).isFile()) {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'public, max-age=86400');
            fs.createReadStream(target).pipe(res);
            return;
          }
          res.statusCode = 404;
          res.end('Not found');
          return;
        }

        // 2. UK / US Pronunciation Audio Proxy (words + full exam sentences) with local disk cache
        if (pathname === '/api/audio') {
          const text = (u.searchParams.get('word') || '').trim();
          const accent = u.searchParams.get('accent') === 'uk' ? 'uk' : 'us';
          if (!text || text.length > 320) {
            sendJson(res, 400, { error: 'invalid audio text' });
            return;
          }
          let cacheBase = text.toLowerCase().replace(/[^a-z0-9\-]/g, '_');
          if (cacheBase.length > 48) {
            let h = 2166136261;
            for (let i = 0; i < text.length; i++) {
              h ^= text.charCodeAt(i);
              h = Math.imul(h, 16777619);
            }
            cacheBase = `sent_${(h >>> 0).toString(16)}`;
          }
          const cached = path.join(AUDIO_CACHE, `${accent}_${cacheBase}.bin`);
          const legacyMp3 = path.join(AUDIO_CACHE, `${accent}_${cacheBase}.mp3`);
          const sendAudioBuf = (buf: Buffer) => {
            const isWav = buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'RIFF';
            res.statusCode = 200;
            res.setHeader('Content-Type', isWav ? 'audio/wav' : 'audio/mpeg');
            res.setHeader('Content-Length', String(buf.length));
            res.setHeader('Cache-Control', 'public, max-age=604800');
            res.end(buf);
          };
          try {
            const hit = fs.existsSync(cached) ? cached : fs.existsSync(legacyMp3) ? legacyMp3 : null;
            if (hit && fs.statSync(hit).size > 500) {
              sendAudioBuf(fs.readFileSync(hit));
              return;
            }
            const typeNum = accent === 'uk' ? 1 : 2;
            const remote = `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(text)}&type=${typeNum}`;
            const upstream = await fetch(remote, {
              headers: { 'User-Agent': 'Mozilla/5.0' },
            });
            if (!upstream.ok) {
              res.statusCode = 502;
              res.end('Upstream audio error');
              return;
            }
            const buf = Buffer.from(await upstream.arrayBuffer());
            if (buf.length > 500) {
              fs.writeFileSync(cached, buf);
            }
            sendAudioBuf(buf);
            return;
          } catch (err) {
            sendJson(res, 502, { error: String(err) });
            return;
          }
        }

        // 3. Transparent dual-protocol LLM proxy (responses + chat/completions)
        if (pathname === '/api/llm/responses' && req.method === 'POST') {
          try {
            const bodyStr = await readBody(req);
            const parsed = JSON.parse(bodyStr);
            const baseUrl = (parsed.baseUrl || '').replace(/\/+$/, '');
            const apiKey = parsed.apiKey || process.env.LEXIREAD_API_KEY || '';
            const model = parsed.model || '';
            const protocol = parsed.protocol === 'chat' ? 'chat' : 'responses';
            const input = parsed.input || '';
            if (!baseUrl || !model || !apiKey) {
              sendJson(res, 400, { error: '请先在设置中完整填写 API 地址、模型与 Key' });
              return;
            }
            const endpoint = protocol === 'chat' ? `${baseUrl}/chat/completions` : `${baseUrl}/responses`;
            const body =
              protocol === 'chat'
                ? { model, messages: [{ role: 'user', content: input }], temperature: 0.3 }
                : { model, input };
            const upstream = await fetch(endpoint, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(body),
            });
            const text = await upstream.text();
            res.statusCode = upstream.status;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(text);
            return;
          } catch (err) {
            sendJson(res, 502, { error: String(err) });
            return;
          }
        }

        // 4. MinerU v4 API Dev Proxy (CORS-free batch upload, polling, and ZIP download in web mode)
        if (pathname === '/api/mineru/batch' && req.method === 'POST') {
          try {
            const token = req.headers['x-mineru-token'] as string;
            if (!token) {
              sendJson(res, 400, { error: '请先在设置中填写 MinerU API Token' });
              return;
            }
            const bodyStr = await readBody(req);
            const upstream = await fetch('https://mineru.net/api/v4/file-urls/batch', {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
              },
              body: bodyStr,
            });
            const text = await upstream.text();
            res.statusCode = upstream.status;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(text);
            return;
          } catch (err) {
            sendJson(res, 502, { error: String(err) });
            return;
          }
        }

        if (pathname === '/api/mineru/upload' && req.method === 'PUT') {
          try {
            const targetUrl = u.searchParams.get('url') || '';
            if (!targetUrl || !isAllowedMinerUHost(targetUrl)) {
              sendJson(res, 400, { error: 'Invalid upload URL' });
              return;
            }
            const buf = await readBuffer(req);
            // Strictly omit Content-Type header to match Aliyun OSS presigned signature
            const upstream = await fetch(targetUrl, {
              method: 'PUT',
              body: new Uint8Array(buf),
            });
            res.statusCode = upstream.status;
            res.end(await upstream.text());
            return;
          } catch (err) {
            sendJson(res, 502, { error: String(err) });
            return;
          }
        }

        if (pathname.startsWith('/api/mineru/result/') && req.method === 'GET') {
          try {
            const token = req.headers['x-mineru-token'] as string;
            const batchId = pathname.slice('/api/mineru/result/'.length);
            if (!token || !batchId) {
              sendJson(res, 400, { error: 'Missing token or batchId' });
              return;
            }
            const upstream = await fetch(
              `https://mineru.net/api/v4/extract-results/batch/${encodeURIComponent(batchId)}`,
              {
                headers: {
                  Authorization: `Bearer ${token}`,
                  Accept: 'application/json',
                },
              }
            );
            const text = await upstream.text();
            res.statusCode = upstream.status;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(text);
            return;
          } catch (err) {
            sendJson(res, 502, { error: String(err) });
            return;
          }
        }

        if (pathname === '/api/mineru/download' && req.method === 'GET') {
          try {
            const targetUrl = u.searchParams.get('url') || '';
            if (!targetUrl || !isAllowedMinerUHost(targetUrl)) {
              sendJson(res, 400, { error: 'Invalid download URL' });
              return;
            }
            const upstream = await fetch(targetUrl);
            if (!upstream.ok) {
              res.statusCode = upstream.status;
              res.end('Upstream zip download failed');
              return;
            }
            const buf = Buffer.from(await upstream.arrayBuffer());
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/zip');
            res.setHeader('Content-Length', String(buf.length));
            res.end(buf);
            return;
          } catch (err) {
            sendJson(res, 502, { error: String(err) });
            return;
          }
        }

        // 5. Optional local pre-annotated novel bridge (only active when LEXIREAD_LOCAL_NOVEL_DIR is set)
        if (NOVEL_ROOT && pathname === '/api/local-novel/meta') {
          try {
            const bookPath = path.join(NOVEL_ROOT, 'data', 'book_chapters.json');
            if (!fs.existsSync(bookPath)) {
              sendJson(res, 404, { error: 'book_chapters.json not found' });
              return;
            }
            const book = JSON.parse(fs.readFileSync(bookPath, 'utf-8'));
            const annDir = path.join(NOVEL_ROOT, 'cache', 'annotated');
            const cachedSeqs: number[] = [];
            if (fs.existsSync(annDir)) {
              for (const fn of fs.readdirSync(annDir)) {
                const m = /^ch_(\d+)\.json$/.exec(fn);
                if (m) cachedSeqs.push(Number(m[1]));
              }
            }
            cachedSeqs.sort((a, b) => a - b);
            sendJson(res, 200, {
              title: book.meta?.title || 'Local Book',
              author: book.meta?.author || 'Unknown',
              chapterCount: book.chapter_count,
              firstChapter: book.first_chapter,
              lastChapter: book.last_chapter,
              cachedCount: cachedSeqs.length,
              cachedSeqs,
              toc: book.chapters.map((c: { seq: number; chapter_num: number; title: string; char_count: number }) => ({
                seq: c.seq,
                chapter_num: c.chapter_num,
                title: c.title,
                char_count: c.char_count,
              })),
            });
            return;
          } catch (err) {
            sendJson(res, 500, { error: String(err) });
            return;
          }
        }

        if (NOVEL_ROOT && pathname.startsWith('/api/local-novel/chapter/')) {
          try {
            const seq = Number(pathname.slice('/api/local-novel/chapter/'.length));
            if (!Number.isInteger(seq) || seq < 1) {
              sendJson(res, 400, { error: 'bad seq' });
              return;
            }
            const annFile = path.join(NOVEL_ROOT, 'cache', 'annotated', `ch_${String(seq).padStart(5, '0')}.json`);
            if (fs.existsSync(annFile)) {
              const obj = JSON.parse(fs.readFileSync(annFile, 'utf-8'));
              sendJson(res, 200, { cached: true, chapter: obj });
              return;
            }
            const bookPath = path.join(NOVEL_ROOT, 'data', 'book_chapters.json');
            const book = JSON.parse(fs.readFileSync(bookPath, 'utf-8'));
            const ch = book.chapters.find((c: { seq: number }) => c.seq === seq);
            if (!ch) {
              sendJson(res, 404, { error: 'chapter not found' });
              return;
            }
            sendJson(res, 200, { cached: false, chapter: { ...ch, annotations: [] } });
            return;
          } catch (err) {
            sendJson(res, 500, { error: String(err) });
            return;
          }
        }

        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), lexireadLocalBackend()],
  server: {
    host: '0.0.0.0',
    port: 5178,
  },
});
