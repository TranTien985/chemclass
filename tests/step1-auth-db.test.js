const http = require('node:http');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

process.env.SESSION_SECRET = 'test_secret_step1';
process.env.NODE_ENV = 'test';

const { startTestMongo, stopTestMongo } = require('./helpers/mongoTestHelper');
const app = require('../src/app');
const db = require('../src/config/db');

let server;
let baseUrl;
let cookieJar = '';

function updateCookies(resHeaders) {
  const setCookie = resHeaders['set-cookie'];
  if (!setCookie) return;
  const map = new Map();
  if (cookieJar) {
    for (const part of cookieJar.split('; ')) {
      const [k, v] = part.split('=');
      if (k) map.set(k, v);
    }
  }
  for (const raw of setCookie) {
    const pair = raw.split(';')[0];
    const [k, v] = pair.split('=');
    if (v === '') map.delete(k);
    else map.set(k, v);
  }
  cookieJar = Array.from(map.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

function request(method, urlPath, formBody = null) {
  return new Promise((resolve, reject) => {
    const payload = formBody ? new URLSearchParams(formBody).toString() : null;
    const headers = {};
    if (cookieJar) headers['Cookie'] = cookieJar;
    if (payload) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request(`${baseUrl}${urlPath}`, { method, headers }, (res) => {
      updateCookies(res.headers);
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: buffer.toString('utf8'),
          buffer
        });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function extractCsrf(html) {
  const m = html.match(/name="_csrf"\s+value="([^"]+)"/);
  return m ? m[1] : '';
}

before(async () => {
  await startTestMongo();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await stopTestMongo();
});

test('1. Chưa có tài khoản: truy cập / chuyển hướng sang /setup', async () => {
  const res = await request('GET', '/');
  assert.equal(res.status, 302);
  assert.equal(res.headers.location, '/setup');
});

test('2. Thiết lập tài khoản gia sư lần đầu thành công và khoá trang /setup', async () => {
  const getRes = await request('GET', '/setup');
  assert.equal(getRes.status, 200);
  const csrf = extractCsrf(getRes.body);
  assert.ok(csrf.length > 10);

  const postRes = await request('POST', '/setup', {
    _csrf: csrf,
    display_name: 'Lớp Hoá Cô Lan',
    username: 'colan',
    password: 'password123',
    confirm_password: 'password123'
  });
  assert.equal(postRes.status, 302);
  assert.equal(postRes.headers.location, '/');

  // Vào Dashboard thành công
  const dashRes = await request('GET', '/');
  assert.equal(dashRes.status, 200);
  assert.match(dashRes.body, /Lớp Hoá Cô Lan/);

  // Trang /setup bị khoá sau khi đã có tài khoản
  const setupAgain = await request('GET', '/setup');
  assert.equal(setupAgain.status, 302);
  assert.equal(setupAgain.headers.location, '/login');
});

test('3. Lưu cài đặt ngân hàng và tải file sao lưu JSON (.json)', async () => {
  const getSettings = await request('GET', '/settings');
  assert.equal(getSettings.status, 200);
  const csrf = extractCsrf(getSettings.body);

  const saveRes = await request('POST', '/settings/profile', {
    _csrf: csrf,
    tutor_name: 'Lớp Hoá Cô Lan Anh',
    tutor_phone: '0912345678',
    bank_name: 'Vietcombank',
    bank_account_no: '0123456789',
    bank_account_name: 'nguyen thi lan anh',
    invoice_footer_note: 'Cảm ơn quý phụ huynh!'
  });
  assert.equal(saveRes.status, 302);

  const map = await db.getSettingsMap();
  assert.equal(map.bank_name, 'Vietcombank');
  assert.equal(map.bank_account_name, 'NGUYEN THI LAN ANH');

  const backupRes = await request('GET', '/settings/backup');
  assert.equal(backupRes.status, 200);
  assert.match(backupRes.headers['content-type'], /application\/json/);
  const parsed = JSON.parse(backupRes.body);
  assert.equal(parsed.app, 'quan-ly-lop-hoc-hoa');
  assert.ok(Array.isArray(parsed.settings));
  assert.ok(Array.isArray(parsed.students));
  assert.ok(Array.isArray(parsed.classes));
  assert.ok(Array.isArray(parsed.invoices));
});

test('4. Đăng xuất và đăng nhập lại chính xác', async () => {
  const dashRes = await request('GET', '/');
  const csrf = extractCsrf(dashRes.body);

  const logoutRes = await request('POST', '/logout', { _csrf: csrf });
  assert.equal(logoutRes.status, 302);
  assert.equal(logoutRes.headers.location, '/login');

  // Chưa đăng nhập không vào được /
  const unauthRes = await request('GET', '/');
  assert.equal(unauthRes.status, 302);
  assert.equal(unauthRes.headers.location, '/login');

  // Đăng nhập sai mật khẩu bị từ chối
  const loginPage = await request('GET', '/login');
  const loginCsrf = extractCsrf(loginPage.body);
  const wrongRes = await request('POST', '/login', {
    _csrf: loginCsrf,
    username: 'colan',
    password: 'wrongpassword'
  });
  assert.equal(wrongRes.status, 401);

  // Đăng nhập đúng mật khẩu
  const rightCsrf = extractCsrf(wrongRes.body);
  const okRes = await request('POST', '/login', {
    _csrf: rightCsrf,
    username: 'colan',
    password: 'password123'
  });
  assert.equal(okRes.status, 302);
  assert.equal(okRes.headers.location, '/');
});
