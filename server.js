'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
// 部署到云平台时可把 DATA_DIR 指向持久化磁盘，避免重启后数据和视频丢失
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const PARTS_DIR = path.join(UPLOAD_DIR, '.parts');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const SEED_FILE = path.join(DATA_DIR, 'seed.json');
const CODE_FILE = path.join(DATA_DIR, 'admin-code.txt');
const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const MAX_UPLOAD = 25 * 1024 * 1024;        // 旧接口单文件上限（兼容）
const MAX_MEDIA = 300 * 1024 * 1024;        // 单个视频/图片上限 300MB
const CHUNK_SIZE = 2 * 1024 * 1024;          // 每片 2MB

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(PARTS_DIR, { recursive: true });
if (!fs.existsSync(DB_FILE)) {
  fs.copyFileSync(SEED_FILE, DB_FILE);
}
if (!fs.existsSync(CODE_FILE)) {
  fs.writeFileSync(CODE_FILE, String(crypto.randomInt(100000, 1000000)), 'utf8');
}
const ADMIN_CODE = process.env.ADMIN_CODE || fs.readFileSync(CODE_FILE, 'utf8').trim();

const sessions = new Map(); // token -> expiresAt
const SESSION_MS = 12 * 60 * 60 * 1000;

function readDb() {
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}

function writeDb(data) {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, DB_FILE);
}

function json(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function authorized(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  const exp = sessions.get(token);
  if (!exp) return false;
  if (Date.now() > exp) {
    sessions.delete(token);
    return false;
  }
  return true;
}

function body(req, limit = 30 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > limit) {
        reject(new Error('内容过大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function validShape(d) {
  return d && typeof d === 'object' &&
    Array.isArray(d.teams) && Array.isArray(d.players) &&
    Array.isArray(d.matches) && Array.isArray(d.announcements) &&
    Array.isArray(d.events) && Array.isArray(d.performances) &&
    Array.isArray(d.fees);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4',
  '.ico': 'image/x-icon',
};

function lanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const n of nets[name] || []) {
      if (n.family === 'IPv4' && !n.internal) return n.address;
    }
  }
  return '';
}

function serveFile(req, res, full) {
  fs.stat(full, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const type = MIME[path.extname(full).toLowerCase()] || 'application/octet-stream';
    // 媒体文件可长缓存；页面/脚本/样式必须实时生效，避免改版后预览仍是旧页面
    const cacheControl = full.startsWith(UPLOAD_DIR + path.sep)
      ? 'public, max-age=86400'
      : 'no-cache, no-store, must-revalidate';
    const range = req.headers.range;
    const m = range && range.match(/^bytes=(\d+)-(\d*)$/);
    if (m) {
      const start = Number(m[1]);
      const end = m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
      if (start >= stat.size || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        'Content-Type': type,
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Content-Length': end - start + 1,
        'Cache-Control': cacheControl,
      });
      fs.createReadStream(full, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, {
      'Content-Type': type,
      'Accept-Ranges': 'bytes',
      'Content-Length': stat.size,
      'Cache-Control': cacheControl,
    });
    fs.createReadStream(full).pipe(res);
  });
}

function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath.split('?')[0]);
  if (rel === '/' || rel === '') rel = '/index.html';

  if (rel.startsWith('/uploads/')) {
    const name = path.basename(rel);
    if (name.startsWith('.')) { res.writeHead(403); res.end('Forbidden'); return; }
    return serveFile(req, res, path.join(UPLOAD_DIR, name));
  }

  const full = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!full.startsWith(PUBLIC_DIR + path.sep) && full !== PUBLIC_DIR) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  serveFile(req, res, full);
}

const server = http.createServer(async (req, res) => {
  const url = req.url || '/';
  try {
    if (url.startsWith('/api/')) {
      if (url === '/api/health' && req.method === 'GET') {
        return json(res, 200, { ok: true });
      }
      if (url === '/api/network' && req.method === 'GET') {
        const ip = lanIp();
        let publicUrl = '';
        try {
          const raw = fs.readFileSync(path.join(DATA_DIR, 'public-url.txt'), 'utf8').trim();
          if (/^https:\/\/[A-Za-z0-9.-]+$/.test(raw)) publicUrl = raw;
        } catch (_) { /* 隧道未启动时无此文件 */ }
        return json(res, 200, {
          port: PORT,
          localUrl: `http://localhost:${PORT}`,
          lanUrl: ip ? `http://${ip}:${PORT}` : '',
          publicUrl,
        });
      }
      if (url === '/api/state' && req.method === 'GET') {
        return json(res, 200, readDb());
      }
      if (url === '/api/login' && req.method === 'POST') {
        const b = await body(req);
        if (String(b.code || '').trim() !== ADMIN_CODE) {
          return json(res, 401, { error: '口令不正确' });
        }
        const token = crypto.randomBytes(24).toString('hex');
        sessions.set(token, Date.now() + SESSION_MS);
        return json(res, 200, { token, expiresIn: SESSION_MS });
      }
      if (url === '/api/upload/init' && req.method === 'POST') {
        if (!authorized(req)) return json(res, 401, { error: '请先输入管理口令' });
        const b = await body(req);
        const size = Number(b.size || 0);
        if (!size || size < 1 || size > MAX_MEDIA) {
          return json(res, 400, { error: '文件大小需大于0且不超过300MB' });
        }
        const key = `${b.name || ''}|${size}|${b.lastModified || 0}`;
        const uploadId = crypto.createHash('md5').update(key).digest('hex');
        const partDir = path.join(PARTS_DIR, uploadId);
        fs.mkdirSync(partDir, { recursive: true });
        const uploaded = fs.readdirSync(partDir)
          .filter(f => /^\d+$/.test(f))
          .map(f => Number(f))
          .filter(i => {
            const p = path.join(partDir, String(i));
            try { return fs.statSync(p).size === Math.min(CHUNK_SIZE, size - i * CHUNK_SIZE); }
            catch (_) { return false; }
          })
          .sort((a, b2) => a - b2);
        return json(res, 200, { uploadId, chunkSize: CHUNK_SIZE, uploaded, total: Math.ceil(size / CHUNK_SIZE) });
      }
      if (url === '/api/upload/chunk' && req.method === 'POST') {
        if (!authorized(req)) return json(res, 401, { error: '请先输入管理口令' });
        const b = await body(req);
        if (!/^[a-f0-9]{32}$/.test(b.uploadId || '') || !Number.isInteger(b.index) || b.index < 0) {
          return json(res, 400, { error: '分片参数不正确' });
        }
        const m = String(b.data || '').match(/^data:[^;]+;base64,(.+)$/);
        if (!m) return json(res, 400, { error: '分片数据不正确' });
        const buf = Buffer.from(m[1], 'base64');
        if (!buf.length || buf.length > CHUNK_SIZE + 1024) {
          return json(res, 400, { error: '分片大小不正确' });
        }
        const partDir = path.join(PARTS_DIR, b.uploadId);
        fs.mkdirSync(partDir, { recursive: true });
        fs.writeFileSync(path.join(partDir, String(b.index)), buf);
        return json(res, 200, { ok: true });
      }
      if (url === '/api/upload/complete' && req.method === 'POST') {
        if (!authorized(req)) return json(res, 401, { error: '请先输入管理口令' });
        const b = await body(req);
        const uploadId = String(b.uploadId || '');
        if (!/^[a-f0-9]{32}$/.test(uploadId)) return json(res, 400, { error: '上传编号不正确' });
        const mimeMap = {
          'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif',
          'image/webp': '.webp', 'video/mp4': '.mp4', 'video/webm': '.webm',
          'video/quicktime': '.mov', 'video/x-m4v': '.m4v',
        };
        const ext = mimeMap[String(b.mime || '').toLowerCase()];
        if (!ext) return json(res, 400, { error: '仅支持图片或 mp4/webm/mov 视频' });
        const partDir = path.join(PARTS_DIR, uploadId);
        const parts = fs.readdirSync(partDir).filter(f => /^\d+$/.test(f)).map(f => Number(f)).sort((x, y) => x - y);
        if (!parts.length) return json(res, 400, { error: '没有已上传的分片' });
        const targetName = uploadId + ext;
        const target = path.join(UPLOAD_DIR, targetName);
        const out = fs.openSync(target, 'w');
        try {
          for (const i of parts) {
            const buf = fs.readFileSync(path.join(partDir, String(i)));
            fs.writeSync(out, buf, 0, buf.length);
          }
        } finally {
          fs.closeSync(out);
        }
        const size = fs.statSync(target).size;
        fs.rmSync(partDir, { recursive: true, force: true });
        return json(res, 200, { url: '/uploads/' + targetName, size });
      }
      if (url === '/api/upload/abort' && req.method === 'POST') {
        if (!authorized(req)) return json(res, 401, { error: '请先输入管理口令' });
        const b = await body(req);
        const uploadId = String(b.uploadId || '');
        if (/^[a-f0-9]{32}$/.test(uploadId)) {
          fs.rmSync(path.join(PARTS_DIR, uploadId), { recursive: true, force: true });
        }
        return json(res, 200, { ok: true });
      }
      if (url === '/api/upload' && req.method === 'POST') {
        if (!authorized(req)) return json(res, 401, { error: '请先输入管理口令' });
        const b = await body(req);
        const m = String(b.data || '').match(/^data:([^;]+);base64,(.+)$/);
        if (!m) return json(res, 400, { error: '文件格式不正确' });
        const buf = Buffer.from(m[2], 'base64');
        if (!buf.length || buf.length > MAX_UPLOAD) {
          return json(res, 400, { error: '文件不能超过25MB' });
        }
        const mimeMap = {
          'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif',
          'image/webp': '.webp', 'video/mp4': '.mp4', 'video/webm': '.webm',
          'video/quicktime': '.mov',
        };
        const ext = mimeMap[m[1].toLowerCase()];
        if (!ext) return json(res, 400, { error: '仅支持图片或 mp4/webm/mov 视频' });
        const name = crypto.randomBytes(12).toString('hex') + ext;
        fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
        return json(res, 200, { url: '/uploads/' + name, size: buf.length });
      }
      if (url === '/api/state' && req.method === 'PUT') {
        if (!authorized(req)) return json(res, 401, { error: '请先输入管理口令' });
        const b = await body(req);
        if (!validShape(b)) return json(res, 400, { error: '数据结构不完整，已拒绝保存' });
        writeDb(b);
        return json(res, 200, { ok: true });
      }
      if (url === '/api/reset' && req.method === 'POST') {
        if (!authorized(req)) return json(res, 401, { error: '请先输入管理口令' });
        const b = await body(req);
        if (b.confirm !== '确认重置') return json(res, 400, { error: '未确认重置' });
        writeDb(JSON.parse(fs.readFileSync(SEED_FILE, 'utf8')));
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: '接口不存在' });
    }
    serveStatic(req, res, url);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: e.message || '服务器错误' });
  }
});

server.listen(PORT, HOST, () => {
  const ip = lanIp();
  console.log('荔中联贺岁杯网站已启动');
  console.log(`本机访问: http://localhost:${PORT}`);
  if (ip) console.log(`手机同 WiFi 访问: http://${ip}:${PORT}`);
  console.log(`管理口令: ${ADMIN_CODE}`);
});
