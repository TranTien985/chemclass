const http = require('node:http');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

process.env.SESSION_SECRET = 'test_secret_gcal';
process.env.NODE_ENV = 'test';

const { startTestMongo, stopTestMongo } = require('./helpers/mongoTestHelper');
const app = require('../src/app');
const db = require('../src/config/db');
const { Class } = db.models;
const { todayISO } = require('../src/utils/format');
const scheduleService = require('../src/services/scheduleService');
const calendarExportService = require('../src/services/calendarExportService');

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

function request(method, urlPath, formBody = null, { useAuth = true } = {}) {
  return new Promise((resolve, reject) => {
    const payload = formBody ? new URLSearchParams(formBody).toString() : null;
    const headers = {};
    if (useAuth && cookieJar) headers['Cookie'] = cookieJar;
    if (payload) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request(`${baseUrl}${urlPath}`, { method, headers }, (res) => {
      if (useAuth) updateCookies(res.headers);
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8')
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
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });

  const setupPage = await request('GET', '/setup');
  await request('POST', '/setup', {
    _csrf: extractCsrf(setupPage.body),
    display_name: 'Gia Sư Hoá',
    username: 'admin',
    password: 'password123',
    confirm_password: 'password123'
  });
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await stopTestMongo();
});

test('1. Tải file .ics, truy cập feed công khai /calendar/:token.ics và nút Thêm vào Google Calendar', async () => {
  const clsDoc = await Class.create({
    name: 'Kèm 1-1 Minh Anh',
    class_type: 'one_on_one',
    grade: '12',
    fee_per_session: 300000,
    location: 'Nhà học sinh',
    start_date: todayISO(),
    status: 'active'
  });

  const sessId = (
    await scheduleService.createSession({
      classId: String(clsDoc._id),
      sessionDate: todayISO(),
      startTime: '18:00',
      endTime: '19:30',
      topic: 'Ôn Este nâng cao'
    })
  ).sessionId;

  // Trang chi tiết buổi dạy có nút Thêm vào Google Calendar
  const detailRes = await request('GET', `/schedule/sessions/${sessId}`);
  assert.equal(detailRes.status, 200);
  assert.match(detailRes.body, /calendar\.google\.com\/calendar\/render/);

  // Tải file .ics khi đã đăng nhập
  const dlRes = await request('GET', '/schedule/export.ics');
  assert.equal(dlRes.status, 200);
  assert.match(dlRes.headers['content-type'], /text\/calendar/);
  assert.match(dlRes.body, /BEGIN:VCALENDAR/);
  assert.match(dlRes.body, /SUMMARY:Kèm 1-1 Minh Anh/);

  // Feed công khai theo token không cần đăng nhập
  const token = await calendarExportService.getOrCreateCalendarToken();
  const feedRes = await request('GET', `/calendar/${token}.ics`, null, { useAuth: false });
  assert.equal(feedRes.status, 200);
  assert.match(feedRes.body, /BEGIN:VEVENT/);

  // Token sai trả 404
  const badRes = await request('GET', '/calendar/invalidtoken123.ics', null, { useAuth: false });
  assert.equal(badRes.status, 404);
});
