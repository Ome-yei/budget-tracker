'use strict';
// Serves the Budget Tracker and keeps its data in budget-data.json next to this file,
// with one dated copy per day in backups/. Run: node server.js  →  http://localhost:8765
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 8765;
const ROOT = __dirname;
const DATA = path.join(ROOT, 'budget-data.json');
const BACKUPS = path.join(ROOT, 'backups');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json' };
const STATIC = new Set(['/index.html', '/app.js', '/styles.css', '/config.js']);

const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local time

function send(res, status, body = '', type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

// Before the first save of each day, keep a copy of what was there.
function backupOncePerDay() {
  const copy = path.join(BACKUPS, `budget-data-${today()}.json`);
  if (!fs.existsSync(DATA) || fs.existsSync(copy)) return;
  fs.mkdirSync(BACKUPS, { recursive: true });
  fs.copyFileSync(DATA, copy);
}

function saveData(req, res) {
  let body = '';
  req.setEncoding('utf8');
  req.on('data', chunk => {
    body += chunk;
    if (body.length > 10e6) req.destroy();
  });
  req.on('end', () => {
    try {
      const data = JSON.parse(body);
      if (!Array.isArray(data.recurring) || !Array.isArray(data.people)) return send(res, 400, 'Not budget data');
      backupOncePerDay();
      // Write to a temp file first so a crash never leaves a half-written data file.
      const tmp = `${DATA}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
      fs.renameSync(tmp, DATA);
      send(res, 204);
    } catch (e) {
      send(res, e instanceof SyntaxError ? 400 : 500, String(e.message));
    }
  });
}

http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname === '/api/data') {
    if (req.method === 'GET') {
      if (!fs.existsSync(DATA)) return send(res, 404, 'No data yet');
      return send(res, 200, fs.readFileSync(DATA), TYPES['.json']);
    }
    if (req.method === 'PUT') return saveData(req, res);
    return send(res, 405);
  }
  const file = pathname === '/' ? '/index.html' : pathname;
  if (req.method !== 'GET' || !STATIC.has(file)) return send(res, 404, 'Not found');
  send(res, 200, fs.readFileSync(path.join(ROOT, file)), TYPES[path.extname(file)]);
}).listen(PORT, '127.0.0.1', () => console.log(`Budget Tracker running at http://localhost:${PORT}`));
