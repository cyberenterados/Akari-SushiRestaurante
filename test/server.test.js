'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');

const ROOT = path.resolve(__dirname, '..');

async function startTestServer(overrides = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akari-test-'));
  const dbPath = path.join(tempDir, 'catalog.json');
  const server = createApp({
    root: ROOT,
    dbPath,
    adminKey: 'test-secret-key',
    ...overrides
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function close() {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  return { baseUrl, dbPath, tempDir, close };
}

async function loginCookie(baseUrl, key = 'test-secret-key') {
  const res = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Akari-Request': '1'
    },
    body: JSON.stringify({ key })
  });
  assert.equal(res.status, 200);
  const rawCookie = res.headers.get('set-cookie');
  assert.ok(rawCookie?.includes('akari_session='));
  assert.ok(rawCookie.includes('HttpOnly'));
  assert.ok(rawCookie.includes('SameSite=Strict'));
  return rawCookie.split(';')[0];
}

test('health, public catalog, static ETag, and HEAD requests', async () => {
  const ctx = await startTestServer({
    siteUrl: 'https://akari.example',
    allowIndexing: '1'
  });

  try {
    const health = await fetch(`${ctx.baseUrl}/api/health`);
    assert.equal(health.status, 200);
    const healthJson = await health.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.status, 'healthy');

    const home = await fetch(`${ctx.baseUrl}/`);
    assert.equal(home.status, 200);
    assert.equal(home.headers.get('x-frame-options'), 'DENY');
    assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(home.headers.get('strict-transport-security'));
    const html = await home.text();
    assert.ok(html.includes('<link rel="canonical" href="https://akari.example/">'));
    assert.ok(html.includes('content="index, follow"'));
    assert.ok(html.includes('name="akari-catalog-source" content="/api/catalog"'));
    assert.ok(html.includes('<a href="/admin">Administración</a>'));

    for (const asset of [
      '/public/css/styles.css',
      '/public/js/app.js',
      '/public/img/sushi.webp',
      '/data/catalog.seed.json'
    ]) {
      const response = await fetch(`${ctx.baseUrl}${asset}`);
      assert.equal(response.status, 200, `${asset} should be served`);
    }

    const css = await fetch(`${ctx.baseUrl}/styles.css`);
    assert.equal(css.status, 200);
    const etag = css.headers.get('etag');
    assert.ok(etag);

    const css304 = await fetch(`${ctx.baseUrl}/styles.css`, {
      headers: { 'If-None-Match': etag }
    });
    assert.equal(css304.status, 304);

    const headHome = await fetch(`${ctx.baseUrl}/`, { method: 'HEAD' });
    assert.equal(headHome.status, 200);
    assert.equal(await headHome.text(), '');

    const catalogRes = await fetch(`${ctx.baseUrl}/api/catalog`);
    assert.equal(catalogRes.status, 200);
    const catalog = await catalogRes.json();
    assert.ok(Array.isArray(catalog.products));
    assert.ok(catalog.products.every(p => p.visible === true));
    assert.equal(catalog.media.carta, null);
  } finally {
    await ctx.close();
  }
});

test('auth protection, CSRF header enforcement, rate limiting, and logout', async () => {
  const ctx = await startTestServer();
  try {
    const unauth = await fetch(`${ctx.baseUrl}/api/admin`);
    assert.equal(unauth.status, 401);

    const noCsrf = await fetch(`${ctx.baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'test-secret-key' })
    });
    assert.equal(noCsrf.status, 403);

    for (let i = 0; i < 8; i++) {
      const bad = await fetch(`${ctx.baseUrl}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Akari-Request': '1' },
        body: JSON.stringify({ key: 'wrong-key' })
      });
      assert.equal(bad.status, 401);
    }

    const locked = await fetch(`${ctx.baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Akari-Request': '1' },
      body: JSON.stringify({ key: 'test-secret-key' })
    });
    assert.equal(locked.status, 429);
  } finally {
    await ctx.close();
  }

  const ctx2 = await startTestServer();
  try {
    const cookie = await loginCookie(ctx2.baseUrl);
    const adminRes = await fetch(`${ctx2.baseUrl}/api/admin`, {
      headers: { Cookie: cookie }
    });
    assert.equal(adminRes.status, 200);

    const logoutRes = await fetch(`${ctx2.baseUrl}/api/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Akari-Request': '1', Cookie: cookie },
      body: '{}'
    });
    assert.equal(logoutRes.status, 200);

    const afterLogout = await fetch(`${ctx2.baseUrl}/api/admin`, {
      headers: { Cookie: cookie }
    });
    assert.equal(afterLogout.status, 401);
  } finally {
    await ctx2.close();
  }
});

test('settings, products CRUD + PATCH, and promotions + media lifecycle', async () => {
  const ctx = await startTestServer();
  try {
    const cookie = await loginCookie(ctx.baseUrl);
    const headers = {
      'Content-Type': 'application/json',
      'X-Akari-Request': '1',
      Cookie: cookie
    };

    const badMap = await fetch(`${ctx.baseUrl}/api/settings`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ whatsapp: '+54 9 11 2233-4455', map: 'http://insecure.example' })
    });
    assert.equal(badMap.status, 400);

    const okSettings = await fetch(`${ctx.baseUrl}/api/settings`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        whatsapp: '+54 9 11 2233-4455',
        address: 'Palermo',
        hours: '19 a 23',
        map: 'https://maps.google.com/?q=akari'
      })
    });
    assert.equal(okSettings.status, 200);
    const savedSettings = await okSettings.json();
    assert.equal(savedSettings.whatsapp, '5491122334455');

    const createdProductRes = await fetch(`${ctx.baseUrl}/api/products`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Ebi Tempura Roll',
        category: 'Rolls',
        description: 'Langostinos crocantes y palta · 8 piezas',
        price: 16500,
        image: '/roll.webp',
        visible: true,
        available: true
      })
    });
    assert.equal(createdProductRes.status, 201);
    const createdProduct = await createdProductRes.json();

    const patchProduct = await fetch(`${ctx.baseUrl}/api/products/${createdProduct.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ available: false })
    });
    assert.equal(patchProduct.status, 200);
    assert.equal((await patchProduct.json()).available, false);

    // PDF upload + inline/download + delete
    const fakePdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'ascii');
    const badPdf = await fetch(`${ctx.baseUrl}/api/carta`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf', 'X-Akari-Request': '1', Cookie: cookie },
      body: Buffer.from('not a pdf')
    });
    assert.equal(badPdf.status, 400);

    const putPdf = await fetch(`${ctx.baseUrl}/api/carta`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf', 'X-Akari-Request': '1', Cookie: cookie },
      body: fakePdf
    });
    assert.equal(putPdf.status, 200);

    const getPdf = await fetch(`${ctx.baseUrl}/carta.pdf`);
    assert.equal(getPdf.status, 200);
    assert.ok(getPdf.headers.get('content-disposition')?.includes('attachment'));

    const getPdfInline = await fetch(`${ctx.baseUrl}/carta.pdf?inline=1`);
    assert.equal(getPdfInline.status, 200);
    assert.equal(getPdfInline.headers.get('content-disposition'), null);

    const delPdf = await fetch(`${ctx.baseUrl}/api/carta`, {
      method: 'DELETE',
      headers: { 'X-Akari-Request': '1', Cookie: cookie }
    });
    assert.equal(delPdf.status, 200);

    const missingPdf = await fetch(`${ctx.baseUrl}/carta.pdf`);
    assert.equal(missingPdf.status, 404);

    // Promotion + JPG upload + cleanup on promotion delete
    const createdPromoRes = await fetch(`${ctx.baseUrl}/api/promotions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: 'Noche de Nigiris',
        description: '20% off pagando en efectivo',
        active: false
      })
    });
    assert.equal(createdPromoRes.status, 201);
    const promo = await createdPromoRes.json();

    const fakeJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const putJpg = await fetch(`${ctx.baseUrl}/api/promotions/${promo.id}/image`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg', 'X-Akari-Request': '1', Cookie: cookie },
      body: fakeJpg
    });
    assert.equal(putJpg.status, 200);

    // Public cannot view inactive promo image, admin can preview it
    const publicPromoImg = await fetch(`${ctx.baseUrl}/promos/${promo.id}.jpg`);
    assert.equal(publicPromoImg.status, 404);

    const adminPromoImg = await fetch(`${ctx.baseUrl}/promos/${promo.id}.jpg`, {
      headers: { Cookie: cookie }
    });
    assert.equal(adminPromoImg.status, 200);

    const delPromo = await fetch(`${ctx.baseUrl}/api/promotions/${promo.id}`, {
      method: 'DELETE',
      headers
    });
    assert.equal(delPromo.status, 200);
    assert.equal(fs.existsSync(path.join(`${ctx.dbPath}.media`, `promo-${promo.id}.jpg`)), false);
  } finally {
    await ctx.close();
  }
});

test('CSRF/Origin protection on media deletes, oversized payload limit, proxy HTTPS, and clean HTML rendering', async () => {
  const ctx = await startTestServer({ trustProxy: '1' });
  try {
    const home = await fetch(`${ctx.baseUrl}/`);
    assert.equal(home.status, 200);
    assert.equal(home.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(home.headers.get('x-permitted-cross-domain-policies'), 'none');
    assert.ok(home.headers.get('content-security-policy')?.includes("object-src 'none'"));
    const html = await home.text();
    assert.equal(/\{\{[A-Z_]+\}\}|<!--\s*CANONICAL\s*-->/.test(html), false);

    const adminPage = await fetch(`${ctx.baseUrl}/admin`);
    assert.equal(adminPage.status, 200);
    assert.equal(adminPage.headers.get('cache-control'), 'no-store');

    const proxyLogin = await fetch(`${ctx.baseUrl}/api/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Akari-Request': '1',
        'X-Forwarded-Proto': 'https'
      },
      body: JSON.stringify({ key: 'test-secret-key' })
    });
    assert.equal(proxyLogin.status, 200);
    assert.ok(proxyLogin.headers.get('set-cookie')?.includes('; Secure'));
    assert.ok(proxyLogin.headers.get('strict-transport-security'));

    const cookie = proxyLogin.headers.get('set-cookie').split(';')[0];

    const delCartaNoCsrf = await fetch(`${ctx.baseUrl}/api/carta`, {
      method: 'DELETE',
      headers: { Cookie: cookie }
    });
    assert.equal(delCartaNoCsrf.status, 403);

    const delPromoImgCrossOrigin = await fetch(`${ctx.baseUrl}/api/promotions/b1/image`, {
      method: 'DELETE',
      headers: {
        Cookie: cookie,
        'X-Akari-Request': '1',
        Origin: 'https://evil.example'
      }
    });
    assert.equal(delPromoImgCrossOrigin.status, 403);

    const crossSiteFetch = await fetch(`${ctx.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Akari-Request': '1',
        'Sec-Fetch-Site': 'cross-site',
        Cookie: cookie
      },
      body: '{}'
    });
    assert.equal(crossSiteFetch.status, 403);

    const oversized = await fetch(`${ctx.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Akari-Request': '1',
        Cookie: cookie
      },
      body: JSON.stringify({ address: 'x'.repeat(20_000) })
    });
    assert.equal(oversized.status, 413);
  } finally {
    await ctx.close();
  }
});
