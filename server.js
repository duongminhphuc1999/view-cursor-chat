import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

const PORT = Number.parseInt(process.env.PORT ?? '8081', 10);
const TRANSCRIPT_PAGE = path.join(__dirname, 'transcripts.html');
const LOCAL_TRANSCRIPT_ROOT = path.join(__dirname, 'agent-transcripts');

function existsDir(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function findTranscriptRoot() {
  const repoSlug = path.basename(__dirname);
  const envRoot = process.env.TRANSCRIPT_DIR;
  const candidates = [];

  if (envRoot && existsDir(envRoot)) candidates.push(envRoot);
  if (existsDir(LOCAL_TRANSCRIPT_ROOT)) candidates.push(LOCAL_TRANSCRIPT_ROOT);

  const homeDir = os.homedir?.() || process.env.HOME || process.env.USERPROFILE || '';
  const cursorProjectsRoot = path.join(homeDir, '.cursor/projects');
  if (existsDir(cursorProjectsRoot)) {
    for (const entry of fs.readdirSync(cursorProjectsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(cursorProjectsRoot, entry.name, 'agent-transcripts');
      if (existsDir(candidate)) candidates.push(candidate);
    }
  }

  const preferred = candidates.find((candidate) => candidate.includes(repoSlug));
  return preferred || candidates[0] || LOCAL_TRANSCRIPT_ROOT;
}

const TRANSCRIPT_ROOT = findTranscriptRoot();
const TRANSCRIPT_BASE_ROOT = path.dirname(TRANSCRIPT_ROOT);

function safeRelativeTranscriptPath(input) {
  if (!input || typeof input !== 'string') {
    const err = new Error('path is required');
    err.status = 400;
    throw err;
  }

  const normalized = path.normalize(input).replace(/^([/\\])+/, '');
  const abs = path.resolve(TRANSCRIPT_ROOT, normalized);
  const root = path.resolve(TRANSCRIPT_ROOT) + path.sep;

  if (abs !== path.resolve(TRANSCRIPT_ROOT) && !abs.startsWith(root)) {
    const err = new Error('Invalid transcript path');
    err.status = 400;
    throw err;
  }

  if (!fs.existsSync(abs)) {
    const err = new Error(`Transcript not found: ${input}`);
    err.status = 404;
    throw err;
  }

  return abs;
}

function safeTranscriptAssetPath(input) {
  if (!input || typeof input !== 'string') {
    const err = new Error('path is required');
    err.status = 400;
    throw err;
  }

  const decoded = input.startsWith('file://') ? fileURLToPath(input) : input;
  const normalized = path.normalize(decoded).replace(/^([/\\])+/, '/');
  const abs = path.isAbsolute(decoded)
    ? path.resolve(decoded)
    : path.resolve(TRANSCRIPT_BASE_ROOT, normalized.replace(/^[/\\]+/, ''));

  const absoluteRoots = [path.resolve(TRANSCRIPT_ROOT), path.resolve(TRANSCRIPT_BASE_ROOT)];

  const inAllowedRoot = absoluteRoots.some((root) => abs === root || abs.startsWith(root + path.sep));
  if (!inAllowedRoot) {
    const err = new Error('Invalid asset path');
    err.status = 400;
    throw err;
  }

  if (!fs.existsSync(abs)) {
    const err = new Error(`Asset not found: ${input}`);
    err.status = 404;
    throw err;
  }

  return abs;
}

function toRelativeTranscriptPath(absPath) {
  return path.relative(TRANSCRIPT_ROOT, absPath).replace(/\\/g, '/');
}

function parseTranscriptLine(line, idx) {
  try {
    const data = JSON.parse(line);
    return {
      id: idx + 1,
      raw: line,
      data,
      ts: data.ts || data.timestamp || null,
      type: data.type || data.role || 'unknown',
    };
  } catch {
    return {
      id: idx + 1,
      raw: line,
      data: { type: 'raw', text: line },
      ts: null,
      type: 'raw',
    };
  }
}

function collectText(value) {
  if (!value) return '';
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) {
    return value.map(collectText).filter(Boolean).join(' ').trim();
  }
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text.trim();
    if (typeof value.content !== 'undefined') return collectText(value.content);
    if (typeof value.message !== 'undefined') return collectText(value.message);
  }
  return '';
}

function cleanupNiceName(text) {
  return text
    .replace(/\s+/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[:\-–—\s]+|[:\-–—\s]+$/g, '')
    .trim();
}

function deriveNiceName(lines, fallbackId) {
  const candidates = [];

  for (const line of lines) {
    const data = line?.data || {};
    const role = String(data.role || data.message?.role || data.author?.role || '').toLowerCase();
    const text = cleanupNiceName(
      collectText(data.message) ||
      collectText(data.content) ||
      collectText(data.text) ||
      collectText(data)
    );

    if (role === 'user' && text) {
      candidates.push(text);
      break;
    }
    if (!candidates.length && text) {
      candidates.push(text);
    }
  }

  const picked = candidates[0] || '';
  const short = picked.length > 72 ? `${picked.slice(0, 69).trim()}…` : picked;
  return short || `Session ${fallbackId.slice(0, 8)}`;
}

function readTranscriptFile(relPath) {
  const absPath = safeRelativeTranscriptPath(relPath);
  const raw = fs.readFileSync(absPath, 'utf8').trim();
  const lines = raw
    ? raw.split('\n').filter(Boolean).map(parseTranscriptLine)
    : [];

  return { absPath, relPath: toRelativeTranscriptPath(absPath), lines };
}

function listJsonlFiles(rootDir) {
  const out = [];
  const stack = [rootDir];

  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(abs);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        out.push(abs);
      }
    }
  }

  return out.sort();
}

function summarizeTranscript(absPath) {
  const raw = fs.readFileSync(absPath, 'utf8').trim();
  const lines = raw ? raw.split('\n').filter(Boolean).map(parseTranscriptLine) : [];
  const stats = fs.statSync(absPath);
  const sessionId = toRelativeTranscriptPath(absPath).split('/')[0];
  return {
    path: toRelativeTranscriptPath(absPath),
    name: path.basename(absPath, '.jsonl'),
    fileName: path.basename(absPath),
    session: sessionId,
    niceName: deriveNiceName(lines, sessionId),
    eventCount: lines.length,
    firstTs: lines[0]?.ts || null,
    lastTs: lines.at(-1)?.ts || null,
    updatedAt: stats.mtime.toISOString(),
    size: stats.size,
  };
}

function listSessions() {
  const files = listJsonlFiles(TRANSCRIPT_ROOT);
  const sessions = new Map();

  for (const file of files) {
    const summary = summarizeTranscript(file);
    const sessionKey = summary.session;
    const current = sessions.get(sessionKey) || {
      session: sessionKey,
      niceName: summary.niceName,
      root: `${sessionKey}/`,
      fileCount: 0,
      eventCount: 0,
      firstTs: null,
      lastTs: null,
      updatedAt: summary.updatedAt,
      mainPath: null,
      files: [],
    };

    current.fileCount += 1;
    current.eventCount += summary.eventCount;
    current.files.push(summary);
    if (!current.niceName || current.niceName === `Session ${sessionKey.slice(0, 8)}`) {
      current.niceName = summary.niceName;
    }
    if (!current.mainPath && summary.fileName === `${sessionKey}.jsonl`) {
      current.mainPath = summary.path;
    }
    current.firstTs = current.firstTs || summary.firstTs;
    current.lastTs = summary.lastTs || current.lastTs;
    current.updatedAt = summary.updatedAt > current.updatedAt ? summary.updatedAt : current.updatedAt;
    sessions.set(sessionKey, current);
  }

  return [...sessions.values()]
    .map((session) => ({
      ...session,
      files: session.files.sort((a, b) => a.path.localeCompare(b.path)),
      mainPath: session.mainPath || session.files[0]?.path || null,
    }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function getSessionDetail(sessionName) {
  if (!sessionName || typeof sessionName !== 'string') {
    const err = new Error('session is required');
    err.status = 400;
    throw err;
  }

  const sessionDir = safeRelativeTranscriptPath(sessionName);
  if (!fs.statSync(sessionDir).isDirectory()) {
    const err = new Error(`Session not found: ${sessionName}`);
    err.status = 404;
    throw err;
  }

  const files = listJsonlFiles(sessionDir).map(summarizeTranscript);
  const mainPath = files.find((file) => file.fileName === `${path.basename(sessionDir)}.jsonl`)?.path
    || files[0]?.path
    || null;

  return {
    session: path.basename(sessionDir),
    niceName: files.find((file) => file.fileName === `${path.basename(sessionDir)}.jsonl`)?.niceName
      || files[0]?.niceName
      || `Session ${path.basename(sessionDir).slice(0, 8)}`,
    sessionPath: toRelativeTranscriptPath(sessionDir),
    fileCount: files.length,
    eventCount: files.reduce((sum, file) => sum + file.eventCount, 0),
    updatedAt: files.reduce((max, file) => (file.updatedAt > max ? file.updatedAt : max), new Date(0).toISOString()),
    files,
    mainPath,
  };
}

function sseWrite(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function getStreamTarget(req) {
  if (req.query.path) return String(req.query.path);
  if (req.query.session) {
    const detail = getSessionDetail(String(req.query.session));
    return detail.mainPath || detail.files[0]?.path || null;
  }
  return null;
}

function serveTranscriptPage(req, res) {
  res.type('html').sendFile(TRANSCRIPT_PAGE);
}

app.get('/', (req, res) => res.redirect('/transcripts'));
app.get('/transcripts', serveTranscriptPage);
app.get('/transcripts/:session([0-9a-fA-F-]{36})', (req, res) => res.redirect(`/transcripts?session=${encodeURIComponent(req.params.session)}`));

app.get('/transcripts.json', (req, res) => {
  res.json({
    transcriptRoot: TRANSCRIPT_ROOT,
    sessions: listSessions(),
  });
});

app.get('/transcripts/file', (req, res, next) => {
  try {
    const filePath = safeTranscriptAssetPath(String(req.query.path ?? ''));
    res.sendFile(filePath);
  } catch (err) {
    next(err);
  }
});

app.get('/transcripts/session.json', (req, res, next) => {
  try {
    const session = getSessionDetail(String(req.query.session ?? ''));
    res.json(session);
  } catch (err) {
    next(err);
  }
});

app.get('/transcripts/stream', (req, res, next) => {
  let targetPath;

  try {
    targetPath = getStreamTarget(req);
    if (!targetPath) {
      const err = new Error('path or session is required');
      err.status = 400;
      throw err;
    }
  } catch (err) {
    next(err);
    return;
  }

  let previousLines = [];
  let watcher = null;
  let heartbeat = null;
  let closed = false;

  const open = () => {
    const { absPath, relPath, lines } = readTranscriptFile(targetPath);
    previousLines = lines;

    sseWrite(res, 'snapshot', {
      path: relPath,
      file: absPath,
      eventCount: lines.length,
      events: lines.map((line) => ({
        id: line.id,
        ts: line.ts,
        type: line.type,
        payload: line.data,
        raw: line.raw,
      })),
    });

    sseWrite(res, 'meta', {
      path: relPath,
      eventCount: lines.length,
      lastEventId: lines.length ? lines[lines.length - 1].id : null,
      fileMtime: fs.statSync(absPath).mtimeMs,
    });

    return absPath;
  };

  const pushDiff = () => {
    if (closed) return;

    try {
      const { absPath, relPath, lines } = readTranscriptFile(targetPath);
      const prevLen = previousLines.length;
      const nextLen = lines.length;

      if (nextLen > prevLen) {
        for (let i = prevLen; i < nextLen; i += 1) {
          const line = lines[i];
          sseWrite(res, 'append', {
            path: relPath,
            file: absPath,
            id: line.id,
            ts: line.ts || new Date().toISOString(),
            type: line.type || 'unknown',
            payload: line.data,
            raw: line.raw,
          });
        }

        previousLines = lines;

        sseWrite(res, 'meta', {
          path: relPath,
          eventCount: lines.length,
          lastEventId: lines.length ? lines[lines.length - 1].id : null,
          fileMtime: fs.statSync(absPath).mtimeMs,
        });
      } else if (nextLen < prevLen) {
        previousLines = lines;
        sseWrite(res, 'snapshot', {
          path: relPath,
          file: absPath,
          eventCount: lines.length,
          events: lines.map((line) => ({
            id: line.id,
            ts: line.ts,
            type: line.type,
            payload: line.data,
            raw: line.raw,
          })),
        });
      }
    } catch (err) {
      sseWrite(res, 'error', {
        code: err.status || 500,
        message: err.message || 'Unknown error',
      });
    }
  };

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  try {
    const absPath = open();
    watcher = fs.watch(absPath, { persistent: true }, () => {
      pushDiff();
    });
  } catch (err) {
    sseWrite(res, 'error', {
      code: err.status || 500,
      message: err.message || 'Transcript not found',
    });
    return res.end();
  }

  heartbeat = setInterval(() => {
    if (closed) return;
    sseWrite(res, 'heartbeat', {
      ts: new Date().toISOString(),
    });
  }, 1000);

  req.on('close', () => {
    closed = true;
    if (watcher) watcher.close();
    if (heartbeat) clearInterval(heartbeat);
    res.end();
  });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || 500;
  if (req.path.startsWith('/transcripts/stream')) {
    return res.status(status).json({ error: err.message || 'Internal error' });
  }
  return res.status(status).type('text').send(err.message || 'Internal error');
});

app.listen(PORT, () => {
  console.log(`Transcript viewer running on http://localhost:${PORT}/transcripts`);
  console.log(`Transcript root: ${TRANSCRIPT_ROOT}`);
});