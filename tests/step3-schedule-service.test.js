const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';

const { startTestMongo, stopTestMongo } = require('./helpers/mongoTestHelper');
const db = require('../src/config/db');
const { Class, Student, Enrollment, Session, Invoice } = db.models;
const scheduleService = require('../src/services/scheduleService');

before(async () => {
  await startTestMongo();
});

after(async () => {
  await stopTestMongo();
});

test('1. Tính toán tuần (Thứ 2 -> Chủ nhật) và tháng không bị lệch múi giờ', () => {
  const wk = scheduleService.getWeekRange('2026-12-06');
  assert.equal(wk.monday, '2026-11-30');
  assert.equal(wk.sunday, '2026-12-06');
  assert.equal(wk.days.length, 7);
  assert.equal(wk.days[0].dayName, 'Thứ 2');
  assert.equal(wk.days[6].dayName, 'Chủ nhật');

  assert.equal(scheduleService.isValidISODate('2026-02-29'), false);
  assert.equal(scheduleService.isValidISODate('2024-02-29'), true);

  const month = scheduleService.getMonthRange('2026-02');
  assert.equal(month.startDate, '2026-02-01');
  assert.equal(month.endDate, '2026-02-28');
  assert.equal(month.prevMonth, '2026-01');
  assert.equal(month.nextMonth, '2026-03');
});

test('2. Sinh lịch tự động: tôn trọng start_date, không sinh trùng, không đè buổi đã huỷ', async () => {
  const clsDoc = await Class.create({
    name: 'Hoá 12 Nâng cao',
    class_type: 'group',
    grade: '12',
    fee_per_session: 150000,
    start_date: '2026-12-08',
    status: 'active',
    schedules: [
      { day_of_week: 2, start_time: '18:00', end_time: '19:30' },
      { day_of_week: 5, start_time: '18:00', end_time: '19:30' }
    ]
  });
  const classId = String(clsDoc._id);

  // Từ 08/12 đến 31/12 gồm: T3(08, 15, 22, 29) = 4 buổi + T6(11, 18, 25) = 3 buổi => Tổng 7 buổi
  const gen1 = await scheduleService.generateSessionsForRange({
    fromDate: '2026-12-01',
    toDate: '2026-12-31',
    classId
  });
  assert.equal(gen1.createdCount, 7);
  assert.equal(gen1.skippedExistingCount, 0);

  // Huỷ buổi ngày 2026-12-11
  const s11 = await Session.findOne({ class_id: classId, session_date: '2026-12-11' }).lean();
  await scheduleService.cancelSession(String(s11._id), 'Cô bận họp');

  // Chạy sinh lịch lại lần 2 -> không tạo thêm buổi nào
  const gen2 = await scheduleService.generateSessionsForRange({
    fromDate: '2026-12-01',
    toDate: '2026-12-31',
    classId
  });
  assert.equal(gen2.createdCount, 0);
  assert.equal(gen2.skippedExistingCount, 7);

  const checkCancelled = await Session.findById(s11._id).lean();
  assert.equal(checkCancelled.status, 'cancelled');
});

test('3. Phát hiện chính xác trùng giờ dạy và cho phép ca dạy nối tiếp nhau', async () => {
  const cls2Doc = await Class.create({
    name: 'Kèm 1-1 Minh Khôi',
    class_type: 'one_on_one',
    grade: '11',
    fee_per_session: 300000,
    start_date: '2026-12-01',
    status: 'active'
  });
  const class2Id = String(cls2Doc._id);

  // 3a) Tạo ca nối tiếp 19:30–21:00 -> HỢP LỆ
  const backToBack = await scheduleService.createSession({
    classId: class2Id,
    sessionDate: '2026-12-08',
    startTime: '19:30',
    endTime: '21:00',
    isMakeup: true
  });
  assert.ok(db.isValidId(backToBack.sessionId));
  assert.equal(backToBack.conflicts.length, 0);

  // 3b) Tạo ca đè khung giờ 18:30–20:00 -> BỊ CHẶN SCHEDULE_CONFLICT
  await assert.rejects(
    async () => {
      await scheduleService.createSession({
        classId: class2Id,
        sessionDate: '2026-12-08',
        startTime: '18:30',
        endTime: '20:00'
      });
    },
    (err) => err.code === 'SCHEDULE_CONFLICT'
  );

  // 3c) Ngày 2026-12-11 lớp Hoá 12 ĐÃ HUỶ -> xếp lớp bù vào 18:00–19:30 HỢP LỆ!
  const onCancelledSlot = await scheduleService.createSession({
    classId: class2Id,
    sessionDate: '2026-12-11',
    startTime: '18:00',
    endTime: '19:30',
    isMakeup: true
  });
  assert.ok(db.isValidId(onCancelledSlot.sessionId));
});

test('4. Điểm danh, bảo toàn đơn giá lịch sử khi đổi giá lớp và khoá sổ tháng', async () => {
  const cls = await Class.findOne({ name: 'Hoá 12 Nâng cao' }).lean();
  const classId = String(cls._id);

  const st1Doc = await Student.create({ full_name: 'Học sinh A', status: 'active' });
  const st2Doc = await Student.create({ full_name: 'Học sinh B', status: 'active' });
  const st1 = String(st1Doc._id);
  const st2 = String(st2Doc._id);

  await Enrollment.create([
    { class_id: cls._id, student_id: st1Doc._id, joined_date: '2026-12-01', status: 'active' },
    { class_id: cls._id, student_id: st2Doc._id, joined_date: '2026-12-01', status: 'active' }
  ]);

  const s08 = await Session.findOne({ class_id: classId, session_date: '2026-12-08' }).lean();
  const rosterBefore = await scheduleService.getSessionDetailWithRoster(String(s08._id));
  assert.equal(rosterBefore.roster.length, 2);
  assert.equal(rosterBefore.roster[0].effective_status, 'present');

  const saved = await scheduleService.saveAttendance(String(s08._id), {
    topic: 'Este - Lipit vận dụng cao',
    note: 'Làm đề số 1',
    records: [
      { studentId: st1, status: 'present', note: '' },
      { studentId: st2, status: 'absent', note: 'Ốm xin nghỉ' }
    ]
  });
  assert.equal(saved.presentCount, 1);
  assert.equal(saved.absentCount, 1);
  assert.equal(saved.feeSnapshot, 150000);

  // Giữa tháng tăng giá lớp lên 180.000đ/buổi
  await scheduleService.updateFuturePlannedSessionFees(classId, 180000, '2026-12-20');

  const after08 = await Session.findById(s08._id).lean();
  const after15 = await Session.findOne({ class_id: classId, session_date: '2026-12-15' }).lean();
  const after22 = await Session.findOne({ class_id: classId, session_date: '2026-12-22' }).lean();
  assert.equal(after08.fee_snapshot, 150000);
  assert.equal(after08.status, 'completed');
  assert.equal(after15.fee_snapshot, 150000);
  assert.equal(after22.fee_snapshot, 180000);

  // Khoá hoá đơn tháng 2026-12 -> chặn sửa điểm danh buổi 08/12
  await Invoice.create({
    student_id: st1Doc._id,
    month_key: '2026-12',
    share_token: 'tok_lock_test_123',
    total_sessions: 1,
    total_amount: 150000,
    is_locked: 1
  });

  await assert.rejects(
    async () => {
      await scheduleService.saveAttendance(String(s08._id), {
        topic: 'Sửa trái phép khi đã khoá sổ',
        records: [{ studentId: st1, status: 'absent', note: '' }]
      });
    },
    (err) => err.code === 'MONTH_LOCKED'
  );
});
