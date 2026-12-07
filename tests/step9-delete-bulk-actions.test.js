const http = require('node:http');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

process.env.SESSION_SECRET = 'test_secret_step9';
process.env.NODE_ENV = 'test';

const { startTestMongo, stopTestMongo } = require('./helpers/mongoTestHelper');
const app = require('../src/app');
const db = require('../src/config/db');
const { Student, Class, Enrollment, Session, Attendance, Invoice } = db.models;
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

test('1. Xoá 1 học sinh và dọn sạch ghi danh, điểm danh, hoá đơn liên quan', async () => {
  const stDoc = await Student.create({ full_name: 'Học Sinh Cần Xoá', status: 'active' });
  const clsDoc = await Class.create({
    name: 'Lớp Hoá Test Xoá HS',
    class_type: 'one_on_one',
    fee_per_session: 200000,
    start_date: '2026-12-01',
    status: 'active'
  });

  await Enrollment.create({
    class_id: clsDoc._id,
    student_id: stDoc._id,
    joined_date: '2026-12-01',
    status: 'active'
  });

  const sessId = (
    await scheduleService.createSession({
      classId: String(clsDoc._id),
      sessionDate: '2026-12-03',
      startTime: '18:00',
      endTime: '19:30'
    })
  ).sessionId;
  await scheduleService.saveAttendance(sessId, {
    records: [{ studentId: String(stDoc._id), status: 'present' }]
  });
  await tuitionService.summarizeMonth('2026-12');

  const page = await request('GET', '/students');
  assert.equal(page.status, 200);
  assert.match(page.body, /select-all-students/);
  assert.match(page.body, /student-row-check/);
  assert.match(page.body, /Học Sinh Cần Xoá/);

  const delRes = await request('POST', `/students/${stDoc._id}/delete`, {
    _csrf: extractCsrf(page.body)
  });
  assert.equal(delRes.status, 302);
  assert.equal(delRes.headers.location, '/students');

  assert.equal(await Student.findById(stDoc._id), null);
  assert.equal(await Enrollment.countDocuments({ student_id: stDoc._id }), 0);
  assert.equal(await Attendance.countDocuments({ student_id: stDoc._id }), 0);
  assert.equal(await Invoice.countDocuments({ student_id: stDoc._id }), 0);
});

test('2. Thao tác hàng loạt Học sinh: thêm vào lớp, chuyển đã nghỉ, kích hoạt lại và xoá hàng loạt', async () => {
  const [s1, s2, s3] = await Student.create([
    { full_name: 'HS Hàng Loạt 1', status: 'active' },
    { full_name: 'HS Hàng Loạt 2', status: 'active' },
    { full_name: 'HS Hàng Loạt 3', status: 'active' }
  ]);
  const clsDoc = await Class.create({
    name: 'Lớp Hoá Hàng Loạt',
    class_type: 'group',
    fee_per_session: 150000,
    start_date: '2026-12-01',
    status: 'active'
  });

  const page = await request('GET', '/students');
  const csrf = extractCsrf(page.body);

  // 2a. Thêm 2 học sinh vào lớp
  const addClassRes = await request('POST', '/students/bulk', [
    ['_csrf', csrf],
    ['action', 'add_to_class'],
    ['target_class_id', String(clsDoc._id)],
    ['student_ids', String(s1._id)],
    ['student_ids', String(s2._id)]
  ]);
  assert.equal(addClassRes.status, 302);
  assert.equal(
    await Enrollment.countDocuments({ class_id: clsDoc._id, status: 'active' }),
    2
  );

  // 2b. Chuyển 2 học sinh sang đã nghỉ
  await request('POST', '/students/bulk', [
    ['_csrf', csrf],
    ['action', 'set_inactive'],
    ['student_ids', String(s1._id)],
    ['student_ids', String(s2._id)]
  ]);
  assert.equal((await Student.findById(s1._id)).status, 'inactive');
  assert.equal((await Student.findById(s2._id)).status, 'inactive');

  // 2c. Kích hoạt lại s1
  await request('POST', '/students/bulk', [
    ['_csrf', csrf],
    ['action', 'set_active'],
    ['student_ids', String(s1._id)]
  ]);
  assert.equal((await Student.findById(s1._id)).status, 'active');

  // 2d. Xoá hàng loạt s2 và s3
  await request('POST', '/students/bulk', [
    ['_csrf', csrf],
    ['action', 'delete'],
    ['student_ids', String(s2._id)],
    ['student_ids', String(s3._id)]
  ]);
  assert.ok(await Student.findById(s1._id));
  assert.equal(await Student.findById(s2._id), null);
  assert.equal(await Student.findById(s3._id), null);
});

test('3. Xoá 1 lớp học và thao tác hàng loạt Lớp học (tạm dừng, xoá hàng loạt)', async () => {
  const st = await Student.create({ full_name: 'HS Thuộc Lớp', status: 'active' });
  const [c1, c2, c3] = await Class.create([
    { name: 'Lớp 1', class_type: 'one_on_one', fee_per_session: 200000, status: 'active' },
    { name: 'Lớp 2', class_type: 'one_on_one', fee_per_session: 200000, status: 'active' },
    { name: 'Lớp 3', class_type: 'group', fee_per_session: 150000, status: 'active' }
  ]);

  await Enrollment.create({
    class_id: c1._id,
    student_id: st._id,
    joined_date: '2026-12-01',
    status: 'active'
  });
  const sess1 = (
    await scheduleService.createSession({
      classId: String(c1._id),
      sessionDate: '2026-12-05',
      startTime: '18:00',
      endTime: '19:30'
    })
  ).sessionId;
  await scheduleService.saveAttendance(sess1, {
    records: [{ studentId: String(st._id), status: 'present' }]
  });

  const classesPage = await request('GET', '/classes');
  assert.equal(classesPage.status, 200);
  assert.match(classesPage.body, /select-all-classes/);
  assert.match(classesPage.body, /class-card-check/);
  const csrf = extractCsrf(classesPage.body);

  // 3a. Xoá 1 lớp -> xoá sạch session, enrollment, attendance của lớp đó
  const delOneRes = await request('POST', `/classes/${c1._id}/delete`, { _csrf: csrf });
  assert.equal(delOneRes.status, 302);
  assert.equal(await Class.findById(c1._id), null);
  assert.equal(await Session.countDocuments({ class_id: c1._id }), 0);
  assert.equal(await Enrollment.countDocuments({ class_id: c1._id }), 0);
  assert.equal(await Attendance.countDocuments({ session_id: sess1 }), 0);

  // 3b. Chuyển trạng thái Tạm dừng hàng loạt
  await request('POST', '/classes/bulk', [
    ['_csrf', csrf],
    ['action', 'set_paused'],
    ['class_ids', String(c2._id)],
    ['class_ids', String(c3._id)]
  ]);
  assert.equal((await Class.findById(c2._id)).status, 'paused');
  assert.equal((await Class.findById(c3._id)).status, 'paused');

  // 3c. Xoá hàng loạt c2 & c3
  await request('POST', '/classes/bulk', [
    ['_csrf', csrf],
    ['action', 'delete'],
    ['class_ids', String(c2._id)],
    ['class_ids', String(c3._id)]
  ]);
  assert.equal(await Class.findById(c2._id), null);
  assert.equal(await Class.findById(c3._id), null);
});
