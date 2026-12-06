const http = require('node:http');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

process.env.SESSION_SECRET = 'test_secret_class_ux';
process.env.NODE_ENV = 'test';

const { startTestMongo, stopTestMongo } = require('./helpers/mongoTestHelper');
const app = require('../src/app');
const db = require('../src/config/db');
const { Student } = db.models;
const { todayISO } = require('../src/utils/format');
const { getDayOfWeekISO, getWeekRange } = require('../src/services/scheduleService');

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

function request(method, urlPath, formPairs = null) {
  return new Promise((resolve, reject) => {
    const payload = formPairs ? new URLSearchParams(formPairs).toString() : null;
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

test('1. Tạo lớp trước -> Lịch dạy tự động hiện ngay không cần bấm Sinh lịch -> Thêm & sửa Học sinh trực tiếp trong lớp', async () => {
  const today = todayISO();
  const todayDow = getDayOfWeekISO(today);
  const weekMonday = getWeekRange(today).monday;

  // Bước 1: Tạo lớp mới có lịch dạy vào đúng thứ của hôm nay
  const newClsPage = await request('GET', '/classes/new');
  assert.equal(newClsPage.status, 200);
  const createClsRes = await request('POST', '/classes', [
    ['_csrf', extractCsrf(newClsPage.body)],
    ['name', 'Hoá 12 Chuyên Đề Hữu Cơ'],
    ['class_type', 'group'],
    ['grade', '12'],
    ['fee_per_session', '160000'],
    ['location', 'Tại nhà cô'],
    ['start_date', weekMonday],
    ['status', 'active'],
    ['schedule_day', String(todayDow)],
    ['schedule_start', '19:00'],
    ['schedule_end', '20:30']
  ]);
  assert.equal(createClsRes.status, 302);
  const classId = createClsRes.headers.location.split('/').pop();

  // Bước 2: Sang ngay trang Lịch dạy (/schedule) -> PHẢI hiển thị ngay buổi dạy tuần này!
  const schedRes = await request('GET', '/schedule');
  assert.equal(schedRes.status, 200);
  assert.match(schedRes.body, /Hoá 12 Chuyên Đề Hữu Cơ/);
  assert.match(schedRes.body, /19:00–20:30/);

  // Bước 3: Ngay trong trang Lớp (/classes/:id), bấm Thêm Học sinh mới vào lớp
  const clsDetail1 = await request('GET', `/classes/${classId}`);
  assert.equal(clsDetail1.status, 200);
  const addStRes = await request('POST', `/classes/${classId}/students/create`, {
    _csrf: extractCsrf(clsDetail1.body),
    full_name: 'Đỗ Khánh Linh',
    grade: '12',
    school: 'THPT Kim Liên',
    student_phone: '0977123456',
    parent_name: 'Chị Hạnh',
    parent_phone: '0911223344',
    note: 'Chăm ngoan'
  });
  assert.equal(addStRes.status, 302);
  assert.equal(addStRes.headers.location, `/classes/${classId}`);

  const clsDetail2 = await request('GET', `/classes/${classId}`);
  assert.match(clsDetail2.body, /Đỗ Khánh Linh/);
  assert.match(clsDetail2.body, /THPT Kim Liên/);
  assert.match(clsDetail2.body, /0911223344/);

  // Bước 4: Sửa nhanh thông tin học sinh ngay trong lớp
  const stRow = await Student.findOne({ full_name: 'Đỗ Khánh Linh' }).lean();
  const editStRes = await request('POST', `/classes/${classId}/students/${stRow._id}/update`, {
    _csrf: extractCsrf(clsDetail2.body),
    full_name: 'Đỗ Khánh Linh',
    grade: '12',
    school: 'THPT Hà Nội - Amsterdam',
    student_phone: '0977123456',
    parent_name: 'Chị Hạnh',
    parent_phone: '0911223344',
    note: 'Mục tiêu 9.5+'
  });
  assert.equal(editStRes.status, 302);
  assert.equal(editStRes.headers.location, `/classes/${classId}`);

  const clsDetail3 = await request('GET', `/classes/${classId}`);
  assert.match(clsDetail3.body, /THPT Hà Nội - Amsterdam/);

  // Bước 5: Bấm xem chi tiết học sinh từ lớp có nút "Quay lại lớp Hoá 12 Chuyên Đề Hữu Cơ"
  const stDetail = await request('GET', `/students/${stRow._id}?fromClass=${classId}`);
  assert.equal(stDetail.status, 200);
  assert.match(stDetail.body, /Quay lại lớp Hoá 12 Chuyên Đề Hữu Cơ/);
});
