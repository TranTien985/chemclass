const http = require('node:http');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

process.env.SESSION_SECRET = 'test_secret_step4b';
process.env.NODE_ENV = 'test';

const { startTestMongo, stopTestMongo } = require('./helpers/mongoTestHelper');
const app = require('../src/app');
const db = require('../src/config/db');
const { Student, Class, Invoice } = db.models;
const scheduleService = require('../src/services/scheduleService');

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

function request(method, urlPath, formBody = null, { useAuthCookies = true, headers: extraHeaders = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = formBody ? new URLSearchParams(formBody).toString() : null;
    const headers = { ...extraHeaders };
    if (useAuthCookies && cookieJar) headers['Cookie'] = cookieJar;
    if (payload) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request(`${baseUrl}${urlPath}`, { method, headers }, (res) => {
      if (useAuthCookies) updateCookies(res.headers);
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

test('1. Tổng kết học phí tháng qua web, đánh dấu gửi Zalo, thu tiền, xuất CSV và mở phiếu /p/:token không cần đăng nhập', async () => {
  const stDoc = await Student.create({
    full_name: 'Lê Thảo Vy',
    grade: '12',
    parent_name: 'Chị Lan',
    parent_phone: '0933445566',
    status: 'active'
  });
  const clsDoc = await Class.create({
    name: 'Kèm 1-1 Thảo Vy',
    class_type: 'one_on_one',
    grade: '12',
    fee_per_session: 250000,
    start_date: '2026-12-01',
    status: 'active'
  });
  const stId = String(stDoc._id);
  const clsId = String(clsDoc._id);

  const s1 = (
    await scheduleService.createSession({
      classId: clsId,
      sessionDate: '2026-12-05',
      startTime: '15:00',
      endTime: '16:30'
    })
  ).sessionId;
  await scheduleService.saveAttendance(s1, {
    topic: 'Amin - Aminoaxit',
    records: [{ studentId: stId, status: 'present' }]
  });

  const tuitionPage = await request('GET', '/tuition?month=2026-12');
  assert.equal(tuitionPage.status, 200);
  const csrf = extractCsrf(tuitionPage.body);

  // Tổng kết tháng
  const sumRes = await request('POST', '/tuition/summarize', {
    _csrf: csrf,
    month_key: '2026-12'
  });
  assert.equal(sumRes.status, 302);

  const afterSum = await request('GET', '/tuition?month=2026-12');
  assert.equal(afterSum.status, 200);
  assert.match(afterSum.body, /Lê Thảo Vy/);
  assert.match(afterSum.body, /250\.000đ/);
  assert.match(afterSum.body, /https:\/\/zalo\.me\/0933445566/);

  const inv = await Invoice.findOne({ student_id: stId, month_key: '2026-12' }).lean();
  assert.ok(inv);

  // Cấu hình ngân hàng MB Bank và kiểm tra phiếu chưa đóng hiển thị đúng ảnh VietQR nội bộ (/p/:token/qr), không dính crossorigin="anonymous"
  await db.setSetting('bank_name', 'MB Bank');
  await db.setSetting('bank_account_no', '0868185542');
  await db.setSetting('bank_account_name', 'NGUYEN THAO LINH');

  const unpaidPublicRes = await request('GET', `/p/${inv.share_token}`, null, { useAuthCookies: false });
  assert.equal(unpaidPublicRes.status, 200);
  assert.match(unpaidPublicRes.body, new RegExp(`src="/p/${inv.share_token}/qr"`));
  assert.doesNotMatch(unpaidPublicRes.body, /crossorigin="anonymous"/);

  // Đánh dấu đã gửi Zalo bằng JSON fetch
  const zaloRes = await request(
    'POST',
    `/tuition/invoices/${inv._id}/zalo-sent`,
    { month_key: '2026-12' },
    { headers: { Accept: 'application/json', 'X-CSRF-Token': extractCsrf(afterSum.body) } }
  );
  assert.equal(zaloRes.status, 200);

  // Đánh dấu đã đóng đủ
  const payRes = await request('POST', `/tuition/invoices/${inv._id}/pay-full`, {
    _csrf: extractCsrf(afterSum.body),
    month_key: '2026-12',
    payment_method: 'transfer'
  });
  assert.equal(payRes.status, 302);

  // Tải file CSV
  const csvRes = await request('GET', '/tuition/export?month=2026-12');
  assert.equal(csvRes.status, 200);
  assert.match(csvRes.headers['content-type'], /text\/csv/);
  assert.match(csvRes.body, /Lê Thảo Vy/);

  // Phụ huynh mở link /p/:token KHÔNG có cookie đăng nhập vẫn xem được giao diện phiếu mới + nút Copy ảnh Phiếu
  const publicRes = await request('GET', `/p/${inv.share_token}`, null, { useAuthCookies: false });
  assert.equal(publicRes.status, 200);
  assert.match(publicRes.body, /Lê Thảo Vy/);
  assert.match(publicRes.body, /250\.000đ/);
  assert.match(publicRes.body, /Đã hoàn thành/);
  assert.match(publicRes.body, /Copy ảnh Phiếu/);

  // Token sai trả về 404
  const badRes = await request('GET', '/p/khongtontai123', null, { useAuthCookies: false });
  assert.equal(badRes.status, 404);
});
