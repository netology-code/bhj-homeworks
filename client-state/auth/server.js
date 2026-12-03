/**
 * Локальный сервер для ДЗ «Авторизация».
 *
 * Эндпоинт:
 *   POST /auth (или /nestjs-backend/auth) — принимает логин и пароль,
 *   отправленные как application/x-www-form-urlencoded или multipart/form-data
 *   (FormData). Ответ при успехе: { success: true, user_id: 123 },
 *   при неверных данных: { success: false }.
 *
 * Учётные данные из задания: логин demo, пароль demo.
 *
 * Запуск:  npm start  (или: node server.js)
 * Порт:    PORT=3333 (по умолчанию)
 *
 * Дополнительно раздаёт статические файлы репозитория homeworks.
 * Страница задания доступна по любому из адресов:
 *   http://localhost:3333/            (документ по умолчанию — task.html)
 *   http://localhost:3333/index.html
 *   http://localhost:3333/client-state/auth/task.html
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT ?? 3333);

const AUTH_PATHS = new Set(['/auth', '/nestjs-backend/auth']);

const STATIC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SITE_ROOT = '/client-state/auth';

/** Учётные данные из задания. */
const USER_LOGIN = 'demo';
const USER_PASSWORD = 'demo';
const USER_ID = 123;

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

/** Читает тело запроса (не больше limitBytes), при превышении возвращает null. */
async function readBody(req, limitBytes = 1_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) {
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Разбирает multipart/form-data на простой объект «имя поля -> значение». */
function parseMultipart(body, boundary) {
  const fields = {};
  const delimiter = `--${boundary}`;
  const text = body.toString('utf-8');

  for (const part of text.split(delimiter)) {
    if (!part.includes('Content-Disposition')) {
      continue;
    }

    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd === -1) {
      continue;
    }

    const headers = part.slice(0, headerEnd);
    const nameMatch = /name="([^"]+)"/i.exec(headers);
    if (nameMatch === null) {
      continue;
    }

    let value = part.slice(headerEnd + 4);
    if (value.endsWith('\r\n')) {
      value = value.slice(0, -2);
    }

    fields[nameMatch[1]] = value;
  }

  return fields;
}

/** Достаёт поля формы из тела запроса в поддерживаемых форматах. */
function parseForm(body, contentType) {
  const type = contentType.toLowerCase();

  if (type.startsWith('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(body.toString('utf-8'));
    return { login: params.get('login'), password: params.get('password') };
  }

  if (type.startsWith('multipart/form-data')) {
    // boundary чувствителен к регистру, поэтому берём его из исходного заголовка.
    const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
    const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2]?.trim();
    if (boundary === undefined) {
      return null;
    }

    const fields = parseMultipart(body, boundary);
    return { login: fields.login, password: fields.password };
  }

  return null;
}

function setCORS(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
}

function sendJSON(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function handleAuth(req, res) {
  const contentType = req.headers['content-type'] ?? '';
  const body = await readBody(req);
  if (body === null) {
    sendJSON(res, 413, { error: 'Request Entity Too Large' });
    return;
  }

  const credentials = parseForm(body, contentType);
  if (credentials === null) {
    sendJSON(res, 400, {
      error: 'Ожидается application/x-www-form-urlencoded или multipart/form-data',
    });
    return;
  }

  const success = credentials.login === USER_LOGIN
    && credentials.password === USER_PASSWORD;

  sendJSON(res, 200, success
    ? { success: true, user_id: USER_ID }
    : { success: false });
}

/** Документы по умолчанию для каталогов: сначала index.html, затем task.html. */
const DEFAULT_DOCS = ['index.html', 'task.html'];

/** Пути-кандидаты для запроса в порядке приоритета; null при некорректном URL. */
function buildCandidates(pathname) {
  // Корень сайта — папка текущего задания: страница доступна по адресам
  // /, /index.html и по пути к каталогу задания без указания документа.
  if (pathname === '/' || pathname === '/index.html') {
    return [path.join(STATIC_ROOT, SITE_ROOT)];
  }

  let relative;
  try {
    relative = decodeURIComponent(pathname);
  } catch (error) {
    return null;
  }

  return [
    // Сначала путь в корне репозитория,
    path.normalize(path.join(STATIC_ROOT, relative)),
    // затем тот же путь в папке задания: благодаря этому относительные
    // ссылки страницы (task.css, task.js) работают и при её открытии
    // по адресу / или /index.html
    path.normalize(path.join(STATIC_ROOT, SITE_ROOT, relative)),
  ];
}

/** По кандидатам находит файл; для каталога — документ по умолчанию. */
async function resolveFile(candidates) {
  for (const candidate of candidates) {
    const stat = await fs.stat(candidate).catch(() => null);
    if (!stat) {
      continue;
    }
    if (stat.isFile()) {
      return candidate;
    }
    if (stat.isDirectory()) {
      for (const doc of DEFAULT_DOCS) {
        const docPath = path.join(candidate, doc);
        if ((await fs.stat(docPath).catch(() => null))?.isFile()) {
          return docPath;
        }
      }
    }
  }
  return null;
}

async function handleStatic(req, res, pathname) {
  const candidates = buildCandidates(pathname);
  if (candidates === null) {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  if (candidates.some((filePath) => !filePath.startsWith(STATIC_ROOT + path.sep))) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  const filePath = await resolveFile(candidates);
  if (filePath === null) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  try {
    const content = await fs.readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
    });
    res.end(content);
  } catch (error) {
    res.writeHead(404);
    res.end('Not Found');
  }
}

const server = http.createServer(async (req, res) => {
  const startedAt = Date.now();
  const { pathname } = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);

  setCORS(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  try {
    if (AUTH_PATHS.has(pathname)) {
      if (req.method === 'POST') {
        await handleAuth(req, res);
      } else {
        sendJSON(res, 405, { error: 'Method Not Allowed' });
      }
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      await handleStatic(req, res, pathname);
    } else {
      sendJSON(res, 405, { error: 'Method Not Allowed' });
    }
  } catch (error) {
    console.error(error);
    if (!res.headersSent) {
      sendJSON(res, 500, { error: 'Internal Server Error' });
    } else {
      res.end();
    }
  } finally {
    console.log(`${new Date().toISOString()} ${req.method} ${req.url} -> ${res.statusCode} (${Date.now() - startedAt} ms)`);
  }
});

server.listen(PORT, () => {
  console.log(`Сервер запущен: http://localhost:${PORT}/auth`);
  console.log(`Страница задания: http://localhost:${PORT}/ (также /index.html и ${SITE_ROOT}/task.html)`);
  console.log(`Статика из: ${STATIC_ROOT}`);
});

const shutdown = () => {
  console.log('\nОстановка сервера');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
