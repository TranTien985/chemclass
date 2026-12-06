const http = require('node:http');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

process.env.SESSION_SECRET = 'test_secret_zalo_tpl';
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

function request(method, urlPath, formBody = null, { headers: extraHeaders = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = formBody ? new URLSearchParams(formBody).toString() : null;
    const headers = { ...extraHeaders };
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

test('1. Tuỳ chỉnh mẫu tin Zalo chung, lưu nội dung riêng từng học sinh và đặt lại theo mẫu chung', async () => {
  const stDoc = await Student.create({
    full_name: 'Hoàng Gia Bảo',
    grade: '12',
    parent_name: 'Chị Thuỷ',
    parent_phone: '0944556677',
    status: 'active'
  });
  const clsDoc = await Class.create({
    name: 'Hoá 12 Luyện Đề',
    class_type: 'group',
    grade: '12',
    fee_per_session: 200000,
    start_date: '2026-12-01',
    status: 'active'
  });
  const stId = String(stDoc._id);
  const clsId = String(clsDoc._id);

  const s1 = (
    await scheduleService.createSession({
      classId: clsId,
      sessionDate: '2026-12-10',
      startTime: '18:00',
      endTime: '19:30'
    })
  ).sessionId;
  await scheduleService.saveAttendance(s1, {
    topic: 'Đề minh hoạ số 1',
    records: [{ studentId: stId, status: 'present' }]
  });
  await tuitionService.summarizeMonth('2026-12');

  const page1 = await request('GET', '/tuition?month=2026-12');
  const csrf = extractCsrf(page1.body);

  // 1. Lưu mẫu tin nhắn Zalo chung theo văn phong riêng của cô
  const customTpl = [
    'Em chào {phu_huynh} ạ!',
    'Em gửi học phí tháng {thang} của bé {hoc_sinh} ({so_buoi} buổi): {tong_tien}.',
    '{chi_tiet_lop}',
    'Link chi tiết: {link_phieu}'
  ].join('\n');

  const tplRes = await request('POST', '/tuition/zalo-template', {
    _csrf: csrf,
    month_key: '2026-12',
    zalo_message_template: customTpl
  });
  assert.equal(tplRes.status, 302);

  const overviewAfterTpl = await tuitionService.getMonthTuitionOverview(
    '2026-12',
    'https://lophoc.vn'
  );
  const inv = overviewAfterTpl.invoices[0];
  assert.match(inv.zalo_message, /Em chào Chị Thuỷ ạ!/);
  assert.match(inv.zalo_message, /bé Hoàng Gia Bảo \(1 buổi\): 200\.000đ/);

  // 2. Lưu nội dung chỉnh sửa riêng cho riêng học sinh Gia Bảo
  const customStudentMsg =
    'Chị Thuỷ ơi, tháng này Gia Bảo làm đề đạt 9.25 điểm rất tốt ạ! Học phí 200.000đ chị nhé.';
  const saveMsgRes = await request(
    'POST',
    `/tuition/invoices/${inv.id}/zalo-message`,
    { month_key: '2026-12', custom_message: customStudentMsg },
    { headers: { Accept: 'application/json', 'X-CSRF-Token': csrf } }
  );
  assert.equal(saveMsgRes.status, 200);
  assert.equal(JSON.parse(saveMsgRes.body).hasCustom, true);

  const overviewCustom = await tuitionService.getMonthTuitionOverview(
    '2026-12',
    'https://lophoc.vn'
  );
  assert.equal(overviewCustom.invoices[0].has_custom_zalo, true);
  assert.equal(overviewCustom.invoices[0].zalo_message, customStudentMsg);
  assert.match(overviewCustom.invoices[0].generated_zalo_message, /Em chào Chị Thuỷ ạ!/);

  // 3. Đặt lại về mẫu chung
  const resetRes = await request(
    'POST',
    `/tuition/invoices/${inv.id}/zalo-message`,
    { month_key: '2026-12', reset_to_template: '1' },
    { headers: { Accept: 'application/json', 'X-CSRF-Token': csrf } }
  );
  assert.equal(resetRes.status, 200);
  assert.equal(JSON.parse(resetRes.body).hasCustom, false);

  const overviewReset = await tuitionService.getMonthTuitionOverview(
    '2026-12',
    'https://lophoc.vn'
  );
  assert.equal(overviewReset.invoices[0].has_custom_zalo, false);
  assert.match(overviewReset.invoices[0].zalo_message, /Em chào Chị Thuỷ ạ!/);
});
