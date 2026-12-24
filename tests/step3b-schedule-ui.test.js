const http = require('node:http');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

process.env.SESSION_SECRET = 'test_secret_step3b';
process.env.NODE_ENV = 'test';

const { startTestMongo, stopTestMongo } = require('./helpers/mongoTestHelper');
const app = require('../src/app');
const db = require('../src/config/db');
const { Student, Class, Enrollment, Session, Attendance, Invoice } = db.models;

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

function request(method, urlPath, formPairs = null, { headers: extraHeaders = {}, json = false } = {}) {
  return new Promise((resolve, reject) => {
    const payload = formPairs
      ? json
        ? JSON.stringify(formPairs)
        : new URLSearchParams(formPairs).toString()
      : null;
    const headers = { ...extraHeaders };
    if (cookieJar) headers['Cookie'] = cookieJar;
    if (payload) {
      headers['Content-Type'] = json ? 'application/json' : 'application/x-www-form-urlencoded';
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

test('1. Sinh lịch qua web, xem tuần/tháng, điểm danh buổi học và báo nghỉ', async () => {
  const st1Doc = await Student.create({
    full_name: 'Nguyễn An',
    parent_phone: '0911111111',
    status: 'active'
  });
  const st2Doc = await Student.create({
    full_name: 'Trần Bình',
    parent_phone: '0922222222',
    status: 'active'
  });
  const clsDoc = await Class.create({
    name: 'Hoá 11 Nhóm Tối',
    class_type: 'group',
    grade: '11',
    fee_per_session: 150000,
    start_date: '2026-12-01',
    status: 'active',
    schedules: [{ day_of_week: 3, start_time: '18:00', end_time: '19:30' }]
  });
  await Enrollment.create([
    { class_id: clsDoc._id, student_id: st1Doc._id, joined_date: '2026-12-01', status: 'active' },
    { class_id: clsDoc._id, student_id: st2Doc._id, joined_date: '2026-12-01', status: 'active' }
  ]);

  const st1 = String(st1Doc._id);
  const st2 = String(st2Doc._id);
  const clsId = String(clsDoc._id);

  // Mở trang lịch tuần
  const schedPage = await request('GET', '/schedule?view=week&date=2026-12-02');
  assert.equal(schedPage.status, 200);
  const csrf = extractCsrf(schedPage.body);

  // Sinh lịch tháng 12/2026
  const genRes = await request('POST', '/schedule/generate', {
    _csrf: csrf,
    from_date: '2026-12-01',
    to_date: '2026-12-31',
    class_id: clsId,
    redirect_to: '/schedule?view=month&month=2026-12'
  });
  assert.equal(genRes.status, 302);

  // Xem chế độ tháng
  const monthPage = await request('GET', '/schedule?view=month&month=2026-12');
  assert.equal(monthPage.status, 200);
  assert.match(monthPage.body, /Hoá 11 Nhóm Tối/);

  // Lấy buổi đầu tiên (2026-12-02 là Thứ 4, dow=3)
  const sessionRow = await Session.findOne({
    class_id: clsId,
    session_date: '2026-12-02'
  }).lean();
  assert.ok(sessionRow);

  const sessionPage = await request('GET', `/schedule/sessions/${sessionRow._id}`);
  assert.equal(sessionPage.status, 200);
  assert.match(sessionPage.body, /Nguyễn An/);
  assert.match(sessionPage.body, /Trần Bình/);

  // Lưu điểm danh: An có mặt, Bình vắng
  const saveRes = await request('POST', `/schedule/sessions/${sessionRow._id}/attendance`, [
    ['_csrf', extractCsrf(sessionPage.body)],
    ['student_ids', st1],
    [`status_${st1}`, 'present'],
    ['student_ids', st2],
    [`status_${st2}`, 'absent'],
    [`note_${st2}`, 'Nghỉ ốm'],
    ['topic', 'Cân bằng phương trình hoá học'],
    ['fee_snapshot', '150000']
  ]);
  assert.equal(saveRes.status, 302);

  const att1 = await Attendance.findOne({ session_id: sessionRow._id, student_id: st1 }).lean();
  const att2 = await Attendance.findOne({ session_id: sessionRow._id, student_id: st2 }).lean();
  assert.equal(att1.status, 'present');
  assert.equal(att2.status, 'absent');
  assert.equal(att2.note, 'Nghỉ ốm');
});

test('2. Tích nhanh Dạy / Nghỉ ngay trên ô lịch tuần và tự động cập nhật học phí tháng', async () => {
  const cls = await Class.findOne({ name: 'Hoá 11 Nhóm Tối' }).lean();
  const sess09 = await Session.findOne({
    class_id: cls._id,
    session_date: '2026-12-09'
  }).lean();
  assert.ok(sess09);

  const weekPage = await request('GET', '/schedule?view=week&date=2026-12-07');
  assert.equal(weekPage.status, 200);
  assert.match(weekPage.body, /quick-status/);
  const csrf = extractCsrf(weekPage.body);

  // Tích nhanh "Dạy" -> chốt buổi completed, điểm danh tất cả học sinh có mặt & tính học phí
  const teachRes = await request('POST', `/schedule/sessions/${sess09._id}/quick-status`, {
    _csrf: csrf,
    action: 'teach',
    redirect_to: '/schedule?view=week&date=2026-12-07'
  });
  assert.equal(teachRes.status, 302);
  assert.equal(teachRes.headers.location, '/schedule?view=week&date=2026-12-07');

  const afterTeach = await Session.findById(sess09._id).lean();
  assert.equal(afterTeach.status, 'completed');
  const attCount = await Attendance.countDocuments({ session_id: sess09._id, status: 'present' });
  assert.equal(attCount, 2);

  // Tích nhanh "Nghỉ" -> huỷ buổi và cập nhật lại học phí
  const cancelRes = await request('POST', `/schedule/sessions/${sess09._id}/quick-status`, {
    _csrf: csrf,
    action: 'cancel',
    redirect_to: '/schedule?view=week&date=2026-12-07'
  });
  assert.equal(cancelRes.status, 302);

  const afterCancel = await Session.findById(sess09._id).lean();
  assert.equal(afterCancel.status, 'cancelled');

  // Kiểm tra học phí tháng 2026-12 của Trần Bình (buổi 02/12 vắng, buổi 09/12 đã tích nghỉ -> không bị tính tiền)
  const binh = await Student.findOne({ full_name: 'Trần Bình' }).lean();
  const binhInv = await Invoice.findOne({ student_id: binh._id, month_key: '2026-12' }).lean();
  assert.equal(binhInv, null);
});

test('3. Thêm buổi lẻ / Lớp ngoài (Học thử) không cần tạo Lớp học trước, lọc riêng và tích nhanh Dạy / Nghỉ + đồng bộ .ics', async () => {
  const schedPage = await request('GET', '/schedule?view=week&date=2026-12-14');
  assert.equal(schedPage.status, 200);
  const csrf = extractCsrf(schedPage.body);

  // Tạo buổi học thử mà KHÔNG chọn class_id
  const createTrialRes = await request('POST', '/schedule/sessions', {
    _csrf: csrf,
    session_mode: 'trial',
    custom_title: 'Học thử Hoá 10 — Em Minh Khôi',
    location: 'Online Zoom',
    fee_snapshot: '0',
    session_date: '2026-12-17',
    start_time: '20:00',
    end_time: '21:30',
    topic: 'Kiểm tra đầu vào chương Nguyên tử'
  });
  assert.equal(createTrialRes.status, 302);
  assert.match(createTrialRes.headers.location, /^\/schedule\/sessions\/[a-f0-9]{24}$/);

  const trialSessionId = createTrialRes.headers.location.split('/').pop();

  // Trang chi tiết buổi học thử hiển thị đúng tên, nhãn Lớp ngoài / Học thử và không có link lớp rỗng
  const detailPage = await request('GET', `/schedule/sessions/${trialSessionId}`);
  assert.equal(detailPage.status, 200);
  assert.match(detailPage.body, /Học thử Hoá 10 — Em Minh Khôi/);
  assert.match(detailPage.body, /Lớp ngoài \/ Học thử/);
  assert.doesNotMatch(detailPage.body, /\/classes\/null/);

  // Hiển thị trên lịch tuần và lọc riêng ?classId=trial
  const filterTrialPage = await request('GET', '/schedule?view=week&date=2026-12-14&classId=trial');
  assert.equal(filterTrialPage.status, 200);
  assert.match(filterTrialPage.body, /Học thử Hoá 10 — Em Minh Khôi/);
  assert.match(filterTrialPage.body, /Học thử \/ Lẻ/);

  // Xuất file Google Calendar .ics có cả buổi học thử
  const icsRes = await request('GET', '/schedule/export.ics');
  assert.equal(icsRes.status, 200);
  assert.match(icsRes.body, /\[Học thử\] Học thử Hoá 10 — Em Minh Khôi/);

  // Tích nhanh "Dạy" trên buổi học thử -> completed ngon lành, không lỗi tổng kết học phí
  const teachTrialRes = await request('POST', `/schedule/sessions/${trialSessionId}/quick-status`, {
    _csrf: extractCsrf(filterTrialPage.body),
    action: 'teach',
    redirect_to: '/schedule?view=week&date=2026-12-14&classId=trial'
  });
  assert.equal(teachTrialRes.status, 302);

  const savedTrial = await Session.findById(trialSessionId).lean();
  assert.equal(savedTrial.status, 'completed');
  assert.equal(savedTrial.class_id, null);
  assert.equal(savedTrial.is_trial, 1);
});

test('4. Tạo buổi bù giữ đúng học phí, sửa giá buổi không cần điểm danh, và kéo thả đổi ngày qua /move', async () => {
  const cls = await Class.findOne({ status: 'active' }).lean();
  assert.ok(cls);

  const schedPage = await request('GET', '/schedule?view=week&date=2026-12-14');
  const csrf = extractCsrf(schedPage.body);

  // 1. Tạo buổi bù có nhập học phí riêng (180.000đ) -> lưu đúng 180.000đ & hiện trên lịch tuần
  const makeupRes = await request('POST', '/schedule/sessions', {
    _csrf: csrf,
    session_mode: 'class',
    class_id: String(cls._id),
    fee_snapshot: '180000',
    session_date: '2026-12-18',
    start_time: '17:00',
    end_time: '18:30',
    is_makeup: '1',
    topic: 'Dạy bù chương Nitơ'
  });
  assert.equal(makeupRes.status, 302);
  const makeupId = makeupRes.headers.location.split('/').pop();

  let sess = await Session.findById(makeupId).lean();
  assert.equal(sess.fee_snapshot, 180000);
  assert.equal(sess.status, 'planned');

  const weekAfter = await request('GET', '/schedule?view=week&date=2026-12-14');
  assert.match(weekAfter.body, /180\.000đ/);
  assert.match(weekAfter.body, /draggable="true"/);
  assert.match(weekAfter.body, /gcal-time-axis/);
  assert.match(weekAfter.body, /06:00/);
  assert.match(weekAfter.body, /23:00/);
  assert.match(weekAfter.body, /data-snap-step="15"/);
  assert.match(weekAfter.body, /data-snap-step="5"/);
  assert.match(weekAfter.body, /sidebar-toggle-btn/);

  // 2. Sửa học phí buổi học sang 220.000đ qua /update -> KHÔNG ép chuyển sang đã điểm danh (vẫn planned)
  const updRes = await request('POST', `/schedule/sessions/${makeupId}/update`, {
    _csrf: extractCsrf(weekAfter.body),
    session_date: '2026-12-18',
    start_time: '17:00',
    end_time: '18:30',
    fee_snapshot: '220000'
  });
  assert.equal(updRes.status, 302);

  sess = await Session.findById(makeupId).lean();
  assert.equal(sess.fee_snapshot, 220000);
  assert.equal(sess.status, 'planned');

  // 3a. Kéo thả chuyển cả ngày lẫn giờ theo bước 15p (17:15 -> 18:45) qua POST /schedule/sessions/:id/move
  const moveRes = await request(
    'POST',
    `/schedule/sessions/${makeupId}/move`,
    {
      session_date: '2026-12-19',
      start_time: '17:15',
      end_time: '18:45'
    },
    { json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': extractCsrf(weekAfter.body) } }
  );
  assert.equal(moveRes.status, 200);
  const movePayload = JSON.parse(moveRes.body);
  assert.equal(movePayload.ok, true);
  assert.equal(movePayload.sessionDate, '2026-12-19');
  assert.equal(movePayload.startTime, '17:15');
  assert.equal(movePayload.endTime, '18:45');

  sess = await Session.findById(makeupId).lean();
  assert.equal(sess.session_date, '2026-12-19');
  assert.equal(sess.start_time, '17:15');
  assert.equal(sess.end_time, '18:45');
  assert.equal(sess.status, 'planned');

  // 3b. Kéo thả nhận cả giờ lẻ như :40 (17:40 -> 19:10) và kéo cạnh dưới chỉnh thời lượng (17:40 -> 19:25)
  const moveOddRes = await request(
    'POST',
    `/schedule/sessions/${makeupId}/move`,
    {
      session_date: '2026-12-19',
      start_time: '17:40',
      end_time: '19:25'
    },
    { json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': extractCsrf(weekAfter.body) } }
  );
  assert.equal(moveOddRes.status, 200);
  const moveOddPayload = JSON.parse(moveOddRes.body);
  assert.equal(moveOddPayload.ok, true);
  assert.equal(moveOddPayload.startTime, '17:40');
  assert.equal(moveOddPayload.endTime, '19:25');

  sess = await Session.findById(makeupId).lean();
  assert.equal(sess.start_time, '17:40');
  assert.equal(sess.end_time, '19:25');

  // 4. Kiểm tra tích nhanh Dạy / Nghỉ qua JSON fetch (0ms Optimistic UI) và đảm bảo không bị lỗi DOM clobbering form.action
  assert.match(weekAfter.body, /form\.getAttribute\('action'\)/);
  assert.doesNotMatch(weekAfter.body, /fetch\(form\.action\b/);

  const jsonTeachRes = await request(
    'POST',
    `/schedule/sessions/${makeupId}/quick-status`,
    { action: 'teach' },
    { json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': extractCsrf(weekAfter.body) } }
  );
  assert.equal(jsonTeachRes.status, 200);
  assert.equal(JSON.parse(jsonTeachRes.body).status, 'completed');

  const jsonCancelRes = await request(
    'POST',
    `/schedule/sessions/${makeupId}/quick-status`,
    { action: 'cancel' },
    { json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': extractCsrf(weekAfter.body) } }
  );
  assert.equal(jsonCancelRes.status, 200);
  assert.equal(JSON.parse(jsonCancelRes.body).status, 'cancelled');

  // Khi đã bấm Nghỉ -> toàn bộ bản ghi điểm danh của buổi đó phải bị xoá sạch (không tính điểm danh buổi nghỉ)
  const cancelledAttCount = await Attendance.countDocuments({ session_id: makeupId });
  assert.equal(cancelledAttCount, 0);

  // Trang chi tiết buổi đã đánh dấu Nghỉ hiển thị "Buổi đã nghỉ", không yêu cầu điểm danh
  const cancelledSessionPage = await request('GET', `/schedule/sessions/${makeupId}`);
  assert.equal(cancelledSessionPage.status, 200);
  assert.match(cancelledSessionPage.body, /Buổi học này đã được đánh dấu Nghỉ/);
});

test('5. Trang Học sinh hiển thị ma trận tích buổi học theo tháng, loại trừ buổi Nghỉ và mở thông tin + thống kê khi bấm tên HS', async () => {
  const cls = await Class.findOne({ name: 'Hoá 11 Nhóm Tối' }).lean();
  const an = await Student.findOne({ full_name: 'Nguyễn An' }).lean();
  const binh = await Student.findOne({ full_name: 'Trần Bình' }).lean();
  assert.ok(cls && an && binh);

  // Trong test 1 & 2 & 4:
  // - Buổi 02/12: completed (An Có mặt = 150.000đ, Bình Vắng = 0đ)
  // - Buổi 09/12: đã tích Nghỉ (cancelled) -> KHÔNG được tính vào điểm danh hay hiện cột cần điểm danh
  // - Buổi 19/12 (makeup): đã tích Nghỉ (cancelled) -> KHÔNG được tính vào điểm danh
  const matrixPage = await request(
    'GET',
    `/students?month=2026-12&classId=${cls._id}`
  );
  assert.equal(matrixPage.status, 200);
  assert.match(matrixPage.body, /HỌC PHÍ &amp; ĐIỂM DANH THÁNG 12\/2026|HỌC PHÍ & ĐIỂM DANH THÁNG 12\/2026/);
  assert.match(matrixPage.body, /att-matrix-table/);
  assert.match(matrixPage.body, /att-mark-present/);
  assert.match(matrixPage.body, /att-mark-absent/);
  assert.match(matrixPage.body, /student-info-trigger/);
  assert.match(matrixPage.body, /studentInfoModal/);

  // Cột ngày 02/12 có mặt, ngày 09/12 đã bấm Nghỉ và ngày 30/12 tương lai chưa học đều KHÔNG xuất hiện làm cột điểm danh
  assert.match(matrixPage.body, /02\/12/);
  assert.doesNotMatch(matrixPage.body, />09\/12</);
  assert.doesNotMatch(matrixPage.body, />30\/12</);

  // Kiểm tra dữ liệu JSON của Modal khi bấm tên Học sinh: Nguyễn An chỉ tính đúng 1 buổi (150.000đ), Trần Bình 0 buổi (1 vắng)
  const jsonMatch = matrixPage.body.match(
    /<script type="application\/json" id="students-modal-json">([\s\S]*?)<\/script>/
  );
  assert.ok(jsonMatch, 'Phải có dữ liệu JSON cho Modal thông tin học sinh');
  const modalData = JSON.parse(jsonMatch[1]);
  const anModal = modalData[String(an._id)];
  const binhModal = modalData[String(binh._id)];
  assert.equal(anModal.month_paid_sessions, 1);
  assert.equal(anModal.month_tuition_formatted, '150.000đ');
  assert.equal(anModal.all_time_present, 1);
  assert.equal(binhModal.month_paid_sessions, 0);
  assert.equal(binhModal.month_absent_sessions, 1);

  // Kiểm tra trang hồ sơ đầy đủ /students/:id có bảng Thống kê buổi học theo từng tháng chính xác
  const anDetail = await request('GET', `/students/${an._id}`);
  assert.equal(anDetail.status, 200);
  assert.match(anDetail.body, /Thống kê buổi học theo từng tháng/);
  assert.match(anDetail.body, /150\.000đ/);
});

test('6. Buổi bấm Nghỉ tự động không tính điểm danh (kể cả đã đổi giờ), chỉ buổi đã qua giờ dạy mà quên chưa bấm mới nhắc', async () => {
  const cls = await Class.findOne({ name: 'Hoá 11 Nhóm Tối' }).lean();
  assert.ok(cls);

  // Các buổi đã qua ngày (16/12, 23/12) đang planned -> trang Học phí hiện cảnh báo quên chưa bấm (2 buổi), KHÔNG đếm buổi tương lai 30/12 hay buổi Nghỉ 09/12
  const tuitionBefore = await request('GET', '/tuition?month=2026-12');
  assert.equal(tuitionBefore.status, 200);
  assert.match(tuitionBefore.body, /quên chưa bấm/);
  const csrf = extractCsrf(tuitionBefore.body);

  // Giả sử giáo viên kéo đổi giờ buổi 09/12 (đang Nghỉ) sang 18:30 rồi bấm Sinh lịch lại -> KHÔNG được đẻ thêm buổi "Chưa điểm danh" trùng ngày 09/12
  const sess09 = await Session.findOne({ class_id: cls._id, session_date: '2026-12-09' }).lean();
  await request(
    'POST',
    `/schedule/sessions/${sess09._id}/move`,
    { session_date: '2026-12-09', start_time: '18:30', end_time: '20:00' },
    { json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': csrf } }
  );
  await request('POST', '/schedule/generate', {
    _csrf: csrf,
    from_date: '2026-12-01',
    to_date: '2026-12-31',
    class_id: String(cls._id)
  });
  const countOn09 = await Session.countDocuments({ class_id: cls._id, session_date: '2026-12-09' });
  assert.equal(countOn09, 1, 'Không được sinh đè thêm buổi planned trên ngày đã báo Nghỉ dù đã đổi giờ');

  // Khi đánh dấu Nghỉ cho 2 buổi đã qua (16/12 và 23/12), cảnh báo chưa điểm danh trên /tuition biến mất hoàn toàn (dù ngày 30/12 tương lai vẫn đang planned)
  const overdueSessions = await Session.find({
    class_id: cls._id,
    session_date: { $in: ['2026-12-16', '2026-12-23'] }
  }).lean();
  for (const s of overdueSessions) {
    await request(
      'POST',
      `/schedule/sessions/${s._id}/quick-status`,
      { action: 'cancel' },
      { json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': csrf } }
    );
  }

  const tuitionAfter = await request('GET', '/tuition?month=2026-12');
  assert.equal(tuitionAfter.status, 200);
  assert.doesNotMatch(tuitionAfter.body, /quên chưa bấm/);
});
