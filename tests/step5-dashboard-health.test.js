const http = require('node:http');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

process.env.SESSION_SECRET = 'test_secret_step5';
process.env.NODE_ENV = 'test';

const { startTestMongo, stopTestMongo } = require('./helpers/mongoTestHelper');
const app = require('../src/app');
const db = require('../src/config/db');
const { Student, Class } = db.models;
const scheduleService = require('../src/services/scheduleService');
const tuitionService = require('../src/services/tuitionService');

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
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  const setupPage = await request('GET', '/setup');
  await request('POST', '/setup', {
    _csrf: extractCsrf(setupPage.body),
    display_name: 'Lớp Hoá Cô Minh',
    username: 'cominh',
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

test('1. /health trả về ok và Dashboard hiển thị cảnh báo buổi quá hạn + doanh thu tháng', async () => {
  const healthRes = await request('GET', '/health');
  assert.equal(healthRes.status, 200);
  assert.deepEqual(JSON.parse(healthRes.body), { status: 'ok' });

  const stDoc = await Student.create({ full_name: 'Ngô Minh Trí', status: 'active' });
  const clsDoc = await Class.create({
    name: 'Hoá 10 Cơ bản',
    class_type: 'group',
    grade: '10',
    fee_per_session: 120000,
    start_date: '2026-01-01',
    status: 'active'
  });
  const stId = String(stDoc._id);
  const clsId = String(clsDoc._id);

  // Tạo 1 buổi quá khứ chưa điểm danh (overdue planned)
  await scheduleService.createSession({
    classId: clsId,
    sessionDate: '2026-11-01',
    startTime: '18:00',
    endTime: '19:30'
  });

  // Tạo 1 buổi đã điểm danh và tổng kết tháng 2026-11
  const sDone = (
    await scheduleService.createSession({
      classId: clsId,
      sessionDate: '2026-11-08',
      startTime: '18:00',
      endTime: '19:30'
    })
  ).sessionId;
  await scheduleService.saveAttendance(sDone, {
    topic: 'Nguyên tử',
    records: [{ studentId: stId, status: 'present' }]
  });
  await tuitionService.summarizeMonth('2026-11');

  const dashRes = await request('GET', '/');
  assert.equal(dashRes.status, 200);
  assert.match(dashRes.body, /chưa điểm danh/);
  assert.match(dashRes.body, /Hoá 10 Cơ bản/);
  assert.match(dashRes.body, /Tháng 2026-11/);
  assert.match(dashRes.body, /120\.000đ/);
});
