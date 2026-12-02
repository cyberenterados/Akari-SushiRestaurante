'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, randomUUID, createHash, timingSafeEqual } = require('node:crypto');

const CATEGORIES = Object.freeze(['Rolls', 'Nigiris', 'Combinados', 'Entradas', 'Bebidas']);
const ALLOWED_PHOTOS = new Set(['', '/roll.webp', '/nigiri.webp', '/combo.webp']);
const SESSION_LIFETIME_MS = 8 * 60 * 60 * 1000;
const ATTEMPT_WINDOW_MS = 5 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 8;
const MAX_SESSIONS = 500;
const MAX_ATTEMPT_ENTRIES = 2000;
const MAX_JSON_BYTES = 16_384;

const PDF_FORMAT = {
  type: 'application/pdf',
  limit: 15 * 1024 * 1024,
  valid: bytes => bytes.length >= 8 &&
    bytes.subarray(0, 5).toString('ascii') === '%PDF-' &&
    bytes.subarray(-1024).toString('ascii').includes('%%EOF')
};

const JPG_FORMAT = {
  type: 'image/jpeg',
  limit: 5 * 1024 * 1024,
  valid: bytes => bytes.length >= 4 &&
    bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff &&
    bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9
};

const STATIC_FILES = new Map([
  ['/', ['index.html', 'text/html', 'no-cache']],
  ['/admin', ['views/admin.html', 'text/html', 'no-store']],
  ['/styles.css', ['public/css/styles.css', 'text/css', 'public, max-age=300']],
  ['/app.js', ['public/js/app.js', 'text/javascript', 'public, max-age=300']],
  ['/admin.js', ['public/js/admin.js', 'text/javascript', 'public, max-age=300']],
  ['/favicon.svg', ['public/img/favicon.svg', 'image/svg+xml', 'public, max-age=86400']],
  ['/sushi.webp', ['public/img/sushi.webp', 'image/webp', 'public, max-age=86400']],
  ['/fachada.webp', ['public/img/fachada.webp', 'image/webp', 'public, max-age=86400']],
  ['/roll.webp', ['public/img/roll.webp', 'image/webp', 'public, max-age=86400']],
  ['/nigiri.webp', ['public/img/nigiri.webp', 'image/webp', 'public, max-age=86400']],
  ['/combo.webp', ['public/img/combo.webp', 'image/webp', 'public, max-age=86400']],
  ['/public/css/styles.css', ['public/css/styles.css', 'text/css', 'public, max-age=300']],
  ['/public/js/app.js', ['public/js/app.js', 'text/javascript', 'public, max-age=300']],
  ['/public/img/favicon.svg', ['public/img/favicon.svg', 'image/svg+xml', 'public, max-age=86400']],
  ['/public/img/sushi.webp', ['public/img/sushi.webp', 'image/webp', 'public, max-age=86400']],
  ['/public/img/fachada.webp', ['public/img/fachada.webp', 'image/webp', 'public, max-age=86400']],
  ['/public/img/roll.webp', ['public/img/roll.webp', 'image/webp', 'public, max-age=86400']],
  ['/public/img/nigiri.webp', ['public/img/nigiri.webp', 'image/webp', 'public, max-age=86400']],
  ['/public/img/combo.webp', ['public/img/combo.webp', 'image/webp', 'public, max-age=86400']],
  ['/data/catalog.seed.json', ['data/catalog.seed.json', 'application/json; charset=utf-8', 'no-cache']]
]);

function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const name = line.slice(0, eqIndex).trim();
    if (!/^[A-Z0-9_]+$/.test(name) || Object.hasOwn(process.env, name)) continue;
    let value = line.slice(eqIndex + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[name] = value;
  }
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function plain(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function requireText(value, max) {
  const result = plain(value, max);
  if (!result) fail(400, 'Completá los campos obligatorios.');
  return result;
}

function sha256(value) {
  return createHash('sha256').update(value).digest();
}

function escapeMarkup(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));
}

function validateProduct(data) {
  if (!CATEGORIES.includes(data.category) || !Number.isSafeInteger(data.price) || data.price < 1 || data.price > 10_000_000) {
    fail(400, 'Revisá la categoría y el precio entero en pesos.');
  }
  const image = typeof data.image === 'string' ? data.image : '';
  if (!ALLOWED_PHOTOS.has(image)) fail(400, 'Seleccioná una imagen del catálogo.');
  return {
    name: requireText(data.name, 80),
    category: data.category,
    description: plain(data.description, 240),
    price: data.price,
    image,
    visible: data.visible === true,
    available: data.available === true
  };
}

function validatePromotion(data) {
  return {
    title: requireText(data.title, 80),
    description: requireText(data.description, 240),
    active: data.active === true
  };
}

function validateSettings(data) {
  const whatsapp = plain(data.whatsapp, 30).replace(/[+\s()-]/g, '');
  const map = plain(data.map, 500);
  if (whatsapp && !/^[1-9]\d{7,14}$/.test(whatsapp)) {
    fail(400, 'Ingresá el número internacional completo.');
  }
  if (map) {
    try {
      if (new URL(map).protocol !== 'https:') throw new Error('Protocolo inválido');
    } catch {
      fail(400, 'Ingresá una URL HTTPS para el mapa.');
    }
  }
  return {
    whatsapp,
    map,
    address: plain(data.address, 150),
    hours: plain(data.hours, 150)
  };
}

function createApp(options = {}) {
  const root = options.root || __dirname;
  const dbPath = options.dbPath || process.env.AKARI_DATA || path.join(root, 'data', 'catalog.json');
  const seedPath = options.seedPath || path.join(root, 'data', 'catalog.seed.json');
  const mediaDir = `${dbPath}.media`;
  const cartaFile = path.join(mediaDir, 'carta.pdf');
  const adminKey = options.adminKey ?? process.env.ADMIN_KEY;
  const siteUrlRaw = options.siteUrl ?? process.env.SITE_URL;
  const site = siteUrlRaw ? new URL(siteUrlRaw) : null;

  if (site && (!['http:', 'https:'].includes(site.protocol) || site.username || site.password || site.pathname !== '/' || site.search || site.hash)) {
    throw new Error('SITE_URL debe ser el origen del sitio, sin rutas ni credenciales.');
  }

  const indexable = Boolean(site && (options.allowIndexing ?? process.env.ALLOW_INDEXING) === '1');
  const secureCookie = site?.protocol === 'https:' || (options.secureCookie ?? process.env.SECURE_COOKIE) === '1';
  const trustProxy = (options.trustProxy ?? process.env.TRUST_PROXY) === '1';

  let catalog = JSON.parse(fs.readFileSync(fs.existsSync(dbPath) ? dbPath : seedPath, 'utf8'));
  const sessions = new Map();
  const attempts = new Map();

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [id, expiry] of sessions) if (expiry <= now) sessions.delete(id);
    for (const [ip, attempt] of attempts) if (attempt.expiry <= now) attempts.delete(ip);
  }, 60_000);
  cleanupTimer.unref();

  const promoFile = id => path.join(mediaDir, `promo-${id}.jpg`);
  const mediaStatus = () => ({ carta: fs.existsSync(cartaFile) ? '/carta.pdf' : null });

  function isSecureRequest(req) {
    if (secureCookie) return true;
    if (!trustProxy) return false;
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    return proto === 'https';
  }

  function buildCookie(token, maxAgeSeconds, secure) {
    return `akari_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
  }

  function clientIp(req) {
    if (trustProxy) {
      const forwarded = req.headers['x-forwarded-for'];
      if (typeof forwarded === 'string' && forwarded.trim()) {
        return forwarded.split(',')[0].trim();
      }
    }
    return req.socket.remoteAddress || 'unknown';
  }

  function setBounded(map, key, value, maxSize) {
    if (!map.has(key) && map.size >= maxSize) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
    map.set(key, value);
  }

  function send(req, res, status, type, content, extraHeaders = {}) {
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const headers = {
      'Content-Type': type.includes('image/') || type === 'application/pdf' ? type : `${type}; charset=utf-8`,
      'Content-Length': buffer.length,
      ...extraHeaders
    };
    res.writeHead(status, headers);
    res.end(req.method === 'HEAD' ? undefined : buffer);
  }

  function json(req, res, status, data) {
    send(req, res, status, 'application/json', JSON.stringify(data), {
      'Cache-Control': 'no-store'
    });
  }

  async function readBodyWithLimit(req, limit, tooLargeMessage) {
    const announced = Number(req.headers['content-length']);
    if (Number.isFinite(announced) && announced > limit) {
      req.pause();
      fail(413, tooLargeMessage);
    }
    const chunks = [];
    let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > limit) {
        req.pause();
        fail(413, tooLargeMessage);
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async function readUpload(req, format) {
    if (req.headers['content-type'] !== format.type) fail(415, 'Seleccioná un archivo del formato indicado.');
    const bytes = await readBodyWithLimit(req, format.limit, 'El archivo supera el tamaño permitido.');
    if (!format.valid(bytes)) fail(400, 'El archivo no tiene un formato válido.');
    return bytes;
  }

  function saveUpload(file, bytes) {
    fs.mkdirSync(mediaDir, { recursive: true });
    const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(temporary, bytes, { mode: 0o600 });
      fs.renameSync(temporary, file);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }

  function serveMedia(req, res, file, format, attachment) {
    if (!fs.existsSync(file)) fail(404, 'Archivo no disponible.');
    const bytes = fs.readFileSync(file);
    const headers = { 'Cache-Control': 'no-store' };
    if (attachment) {
      headers['Content-Disposition'] = `attachment; filename="${attachment}"`;
    }
    send(req, res, 200, format.type, bytes, headers);
  }

  async function readJson(req) {
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) fail(415, 'Se requiere JSON.');
    const bytes = await readBodyWithLimit(req, MAX_JSON_BYTES, 'Solicitud demasiado grande.');
    let data;
    try {
      data = JSON.parse(bytes.toString('utf8'));
    } catch {
      fail(400, 'JSON inválido.');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'Datos inválidos.');
    return data;
  }

  function persist(updated) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const temporary = `${dbPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(updated, null, 2), { mode: 0o600 });
      fs.renameSync(temporary, dbPath);
      catalog = updated;
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }

  function isSessionValid(token) {
    return Boolean(token && sessions.get(token) > Date.now());
  }

  function assertMutatingRequest(req) {
    if (req.headers['x-akari-request'] !== '1') fail(403, 'Solicitud inválida.');
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      fail(403, 'Solicitud de origen cruzado rechazada.');
    }
    if (typeof req.headers.origin === 'string') {
      let originUrl;
      try {
        originUrl = new URL(req.headers.origin);
      } catch {
        fail(403, 'Origen inválido.');
      }
      const matchesSite = site && originUrl.origin === site.origin;
      const matchesHost = req.headers.host && originUrl.host === req.headers.host;
      if (!matchesSite && !matchesHost) {
        fail(403, 'Origen no autorizado.');
      }
    }
  }

  async function handleApi(req, res, pathname) {
    if (!['GET', 'HEAD'].includes(req.method)) {
      assertMutatingRequest(req);
    }

    if (pathname === '/api/health' && req.method === 'GET') {
      return json(req, res, 200, {
        ok: true,
        status: 'healthy',
        uptime: Math.floor(process.uptime())
      });
    }

    if (pathname === '/api/catalog' && req.method === 'GET') {
      return json(req, res, 200, {
        categories: CATEGORIES,
        settings: catalog.settings,
        media: mediaStatus(),
        products: catalog.products.filter(item => item.visible),
        promotions: catalog.promotions
          .filter(item => item.active)
          .map(item => ({
            ...item,
            image: fs.existsSync(promoFile(item.id)) ? `/promos/${item.id}.jpg` : null
          }))
      });
    }

    const token = req.headers.cookie?.match(/(?:^|;\s*)akari_session=([a-f0-9]{64})(?:;|$)/)?.[1];
    const authenticated = isSessionValid(token);

    if (pathname === '/api/login' && req.method === 'POST') {
      if (!adminKey) fail(503, 'El servidor requiere configurar ADMIN_KEY.');
      const data = await readJson(req);
      const ip = clientIp(req);
      const now = Date.now();
      const previous = attempts.get(ip);
      const attempt = previous?.expiry > now ? previous : { count: 0, expiry: now + ATTEMPT_WINDOW_MS };
      if (attempt.count >= MAX_LOGIN_ATTEMPTS) {
        fail(429, 'Demasiados intentos. Probá en unos minutos.');
      }
      if (typeof data.key !== 'string' || !timingSafeEqual(sha256(data.key), sha256(adminKey))) {
        attempt.count += 1;
        setBounded(attempts, ip, attempt, MAX_ATTEMPT_ENTRIES);
        fail(401, 'Clave incorrecta.');
      }
      attempts.delete(ip);
      if (token) sessions.delete(token);
      const nextToken = randomBytes(32).toString('hex');
      setBounded(sessions, nextToken, now + SESSION_LIFETIME_MS, MAX_SESSIONS);
      res.setHeader('Set-Cookie', buildCookie(nextToken, SESSION_LIFETIME_MS / 1000, isSecureRequest(req)));
      return json(req, res, 200, { ok: true });
    }

    if (!authenticated) fail(401, 'Ingresá con la clave de administración.');

    if (pathname === '/api/logout' && req.method === 'POST') {
      await readJson(req);
      if (token) sessions.delete(token);
      res.setHeader('Set-Cookie', buildCookie('', 0, isSecureRequest(req)));
      return json(req, res, 200, { ok: true });
    }

    if (pathname === '/api/admin' && req.method === 'GET') {
      return json(req, res, 200, {
        ...catalog,
        categories: CATEGORIES,
        media: mediaStatus(),
        promotions: catalog.promotions.map(item => ({
          ...item,
          hasImage: fs.existsSync(promoFile(item.id))
        }))
      });
    }

    if (pathname === '/api/carta' && req.method === 'DELETE') {
      fs.rmSync(cartaFile, { force: true });
      return json(req, res, 200, { ok: true });
    }

    const promoUploadMatch = pathname.match(/^\/api\/promotions\/([a-f0-9-]+)\/image$/);
    if (promoUploadMatch && req.method === 'DELETE') {
      const id = promoUploadMatch[1];
      if (!catalog.promotions.some(item => item.id === id)) fail(404, 'Promoción inexistente.');
      fs.rmSync(promoFile(id), { force: true });
      return json(req, res, 200, { ok: true });
    }

    if (req.method === 'PUT' && (pathname === '/api/carta' || promoUploadMatch)) {
      const bytes = await readUpload(req, promoUploadMatch ? JPG_FORMAT : PDF_FORMAT);
      if (!isSessionValid(token)) fail(401, 'Ingresá con la clave de administración.');
      const id = promoUploadMatch?.[1];
      if (id && !catalog.promotions.some(item => item.id === id)) fail(404, 'Promoción inexistente.');
      saveUpload(id ? promoFile(id) : cartaFile, bytes);
      return json(req, res, 200, { ok: true });
    }

    if (pathname === '/api/settings' && req.method === 'PUT') {
      const value = validateSettings(await readJson(req));
      persist({ ...catalog, settings: value });
      return json(req, res, 200, value);
    }

    const resourceMatch = pathname.match(/^\/api\/(products|promotions)(?:\/([a-f0-9-]+))?$/);
    if (!resourceMatch) fail(404, 'Ruta inexistente.');
    const [, collection, id] = resourceMatch;

    if ((!id && req.method !== 'POST') || (id && !['PUT', 'PATCH', 'DELETE'].includes(req.method))) {
      fail(405, 'Método no permitido.');
    }

    const items = catalog[collection];
    const existing = id ? items.find(item => item.id === id) : null;
    if (id && !existing) fail(404, 'Registro inexistente.');

    if (req.method === 'DELETE') {
      persist({ ...catalog, [collection]: items.filter(item => item.id !== id) });
      if (collection === 'promotions') fs.rmSync(promoFile(id), { force: true });
      return json(req, res, 200, { ok: true });
    }

    const data = await readJson(req);

    const merged = req.method === 'PATCH' ? { ...existing, ...data } : data;
    const validated = collection === 'products' ? validateProduct(merged) : validatePromotion(merged);
    const value = { ...validated, id: id || randomUUID() };
    persist({
      ...catalog,
      [collection]: id ? items.map(item => (item.id === id ? value : item)) : [...items, value]
    });
    return json(req, res, id ? 200 : 201, value);
  }

  function applySecurityHeaders(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self'; object-src 'none'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    );
    if (isSecureRequest(req)) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
  }

  function renderIndexHtml(rawHtml) {
    const image = site ? escapeMarkup(new URL('/fachada.webp', site).href) : '/fachada.webp';
    const canonical = site
      ? `<link rel="canonical" href="${escapeMarkup(site.href)}"><meta property="og:url" content="${escapeMarkup(site.href)}">`
      : '';
    return rawHtml
      .replace(/(<meta property="og:image" content=")[^"]*(")/, `$1${image}$2`)
      .replace(/(<meta name="twitter:image" content=")[^"]*(")/, `$1${image}$2`)
      .replace(/<!--\s*CANONICAL\s*-->|\{\{CANONICAL\}\}/, canonical)
      .replace(/(<meta name="robots" content=")[^"]*(")/, `$1${indexable ? 'index, follow' : 'noindex, nofollow'}$2`)
      .replace('content="data/catalog.seed.json"', 'content="/api/catalog"')
      .replace(
        '<span data-admin-status>Panel de administración en preparación</span>',
        '<a href="/admin">Administración</a>'
      );
  }

  const server = http.createServer(async (req, res) => {
    applySecurityHeaders(req, res);
    try {
      let url;
      try {
        url = new URL(req.url, 'http://localhost');
      } catch {
        fail(400, 'URL inválida.');
      }

      const pathname = url.pathname;
      if (!indexable || !['/', '/robots.txt', '/sitemap.xml'].includes(pathname)) {
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      }

      if (pathname.startsWith('/api/')) {
        return await handleApi(req, res, pathname);
      }

      if (!['GET', 'HEAD'].includes(req.method)) {
        fail(405, 'Método no permitido.');
      }

      if (pathname === '/carta') {
        res.writeHead(302, {
          Location: mediaStatus().carta || '/#carta',
          'Cache-Control': 'no-store'
        });
        return res.end();
      }

      if (pathname === '/carta.pdf') {
        const attachment = url.searchParams.has('inline') ? null : 'AKARI_Sushi_Carta.pdf';
        if (!attachment) {
          res.setHeader(
            'Content-Security-Policy',
            "default-src 'self'; object-src 'self'; base-uri 'none'; frame-ancestors 'none'"
          );
        }
        return serveMedia(req, res, cartaFile, PDF_FORMAT, attachment);
      }

      const promoMatch = pathname.match(/^\/promos\/([a-f0-9-]+)\.jpg$/);
      if (promoMatch) {
        const promoId = promoMatch[1];
        const token = req.headers.cookie?.match(/(?:^|;\s*)akari_session=([a-f0-9]{64})(?:;|$)/)?.[1];
        const isActive = catalog.promotions.some(item => item.id === promoId && item.active);
        const isAdminPreview = isSessionValid(token) && catalog.promotions.some(item => item.id === promoId);
        if (isActive || isAdminPreview) {
          const attachment = url.searchParams.has('descargar') ? 'AKARI_Sushi_Promo.jpg' : null;
          return serveMedia(req, res, promoFile(promoId), JPG_FORMAT, attachment);
        }
      }

      if (pathname === '/robots.txt') {
        const sitemap = indexable ? `Sitemap: ${new URL('/sitemap.xml', site).href}\n` : '';
        return send(req, res, 200, 'text/plain', `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\n${sitemap}`);
      }

      if (pathname === '/sitemap.xml') {
        if (!site) fail(404, 'Configurá SITE_URL para generar el sitemap.');
        return send(
          req,
          res,
          200,
          'application/xml',
          `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${escapeMarkup(site.href)}</loc></url></urlset>`
        );
      }

      const fileEntry = STATIC_FILES.get(pathname);
      if (!fileEntry) fail(404, 'Página inexistente.');
      const [filename, contentType, cacheControl] = fileEntry;
      let content = fs.readFileSync(path.join(root, filename));
      if (pathname === '/') {
        content = Buffer.from(renderIndexHtml(content.toString('utf8')), 'utf8');
      }

      const etag = `"${createHash('sha1').update(content).digest('hex')}"`;
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl });
        return res.end();
      }

      return send(req, res, 200, contentType, content, {
        ETag: etag,
        'Cache-Control': cacheControl
      });
    } catch (error) {
      if (!error.status) console.error(error);
      if (error.status === 413) res.setHeader('Connection', 'close');
      return json(req, res, error.status || 500, {
        error: error.status ? error.message : 'Error interno del servidor.'
      });
    }
  });

  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.on('close', () => clearInterval(cleanupTimer));
  return server;
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '.env'));
  const adminKey = process.env.ADMIN_KEY;
  if (!adminKey || adminKey === 'cambia-esta-clave-segura' || adminKey.length < 12) {
    console.warn('ADVERTENCIA: Configurá ADMIN_KEY con al menos 12 caracteres seguros antes de exponer /admin.');
  }
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 3000);
  const server = createApp();

  server.listen(port, host, () => {
    console.log(`AKARI Sushi · http://${host}:${server.address().port}`);
  });

  const shutdown = signal => {
    console.log(`\nCerrando servidor (${signal})…`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

module.exports = {
  createApp,
  CATEGORIES,
  ALLOWED_PHOTOS,
  PDF_FORMAT,
  JPG_FORMAT
};
