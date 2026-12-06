const http = require('node:http');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

process.env.SESSION_SECRET = 'test_secret_step2';
process.env.NODE_ENV = 'test';

const { startTestMongo, stopTestMongo } = require('./helpers/mongoTestHelper');
const app = require('../src/app');
const db = require('../src/config/db');
const { Student, Enrollment } = db.models;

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
    const payload = formPairs
      ? new URLSearchParams(formPairs).toString()
      : null;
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
  const csrf = extractCsrf(setupPage.body);
  await request('POST', '/setup', {
    _csrf: csrf,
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

test('1. Thêm, tìm kiếm, sửa và chuyển trạng thái Học sinh', async () => {
  const formPage = await request('GET', '/students/new');
  assert.equal(formPage.status, 200);
  const csrf = extractCsrf(formPage.body);

  const createRes = await request('POST', '/students', {
    _csrf: csrf,
    full_name: 'Trần Bảo Ngọc',
    grade: '12',
    school: 'THPT Yên Hoà',
    student_phone: '0988111222',
    parent_name: 'Chị Mai',
    parent_phone: '+84912345678',
    note: 'Mục tiêu 9+',
    status: 'active'
  });
  assert.equal(createRes.status, 302);
  assert.match(createRes.headers.location, /^\/students\/[a-f0-9]{24}$/);

  const studentId = createRes.headers.location.split('/').pop();

  // Tìm kiếm theo tên và SĐT đã chuẩn hoá (0912345678)
  const searchRes = await request('GET', '/students?q=0912345678');
  assert.equal(searchRes.status, 200);
  assert.match(searchRes.body, /Trần Bảo Ngọc/);

  // Sửa thông tin
  const editPage = await request('GET', `/students/${studentId}/edit`);
  const editCsrf = extractCsrf(editPage.body);
  const updateRes = await request('POST', `/students/${studentId}`, {
    _csrf: editCsrf,
    full_name: 'Trần Bảo Ngọc',
    grade: '12',
    school: 'THPT Chuyên KHTN',
    student_phone: '0988111222',
    parent_name: 'Chị Mai',
    parent_phone: '0912345678',
    note: 'Đã cập nhật trường',
    status: 'active'
  });
  assert.equal(updateRes.status, 302);

  const detailRes = await request('GET', `/students/${studentId}`);
  assert.match(detailRes.body, /THPT Chuyên KHTN/);
});

test('2. Tạo lớp 1-1 và lớp Nhóm với nhiều lịch tuần, chỉnh giá và ghi danh học sinh', async () => {
  const st = await Student.findOne({ full_name: 'Trần Bảo Ngọc' }).lean();
  assert.ok(st);

  // Tạo thêm học sinh thứ 2
  const stForm = await request('GET', '/students/new');
  await request('POST', '/students', {
    _csrf: extractCsrf(stForm.body),
    full_name: 'Lê Hoàng Nam',
    grade: '11',
    parent_name: 'Anh Hùng',
    parent_phone: '0909000111',
    status: 'active'
  });
  const st2 = await Student.findOne({ full_name: 'Lê Hoàng Nam' }).lean();

  // Tạo lớp Nhóm với 2 khung giờ/tuần
  const clsPage = await request('GET', '/classes/new');
  const csrf = extractCsrf(clsPage.body);
  const createCls = await request('POST', '/classes', [
    ['_csrf', csrf],
    ['name', 'Hoá 12 Nhóm Tối'],
    ['class_type', 'group'],
    ['grade', '12'],
    ['fee_per_session', '150000'],
    ['location', 'Tại nhà cô'],
    ['start_date', '2026-12-01'],
    ['status', 'active'],
    ['schedule_day', '2'],
    ['schedule_start', '18:00'],
    ['schedule_end', '19:30'],
    ['schedule_day', '5'],
    ['schedule_start', '18:00'],
    ['schedule_end', '19:30'],
    ['student_ids', String(st._id)]
  ]);
  assert.equal(createCls.status, 302);
  const classId = createCls.headers.location.split('/').pop();

  // Kiểm tra chi tiết lớp có 2 lịch và 1 học sinh
  const clsDetail = await request('GET', `/classes/${classId}`);
  assert.equal(clsDetail.status, 200);
  assert.match(clsDetail.body, /Hoá 12 Nhóm Tối/);
  assert.match(clsDetail.body, /150\.000đ/);
  assert.match(clsDetail.body, /Trần Bảo Ngọc/);

  // Thêm học sinh thứ 2 vào lớp
  const addStRes = await request('POST', `/classes/${classId}/students`, [
    ['_csrf', extractCsrf(clsDetail.body)],
    ['student_ids', String(st2._id)]
  ]);
  assert.equal(addStRes.status, 302);

  // Sửa giá mỗi buổi lên 180.000đ
  const editClsPage = await request('GET', `/classes/${classId}/edit`);
  await request('POST', `/classes/${classId}`, [
    ['_csrf', extractCsrf(editClsPage.body)],
    ['name', 'Hoá 12 Nhóm Tối'],
    ['class_type', 'group'],
    ['grade', '12'],
    ['fee_per_session', '180000'],
    ['location', 'Tại nhà cô'],
    ['start_date', '2026-12-01'],
    ['status', 'active'],
    ['schedule_day', '2'],
    ['schedule_start', '18:00'],
    ['schedule_end', '19:30']
  ]);

  const updatedDetail = await request('GET', `/classes/${classId}`);
  assert.match(updatedDetail.body, /180\.000đ/);
  assert.match(updatedDetail.body, /Lê Hoàng Nam/);

  // Cho học sinh thứ 2 nghỉ lớp
  await request('POST', `/classes/${classId}/students/${st2._id}/remove`, {
    _csrf: extractCsrf(updatedDetail.body)
  });
  const enrollment2 = await Enrollment.findOne({
    class_id: classId,
    student_id: st2._id
  }).lean();
  assert.equal(enrollment2.status, 'left');
});
