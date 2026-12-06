const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';

const { startTestMongo, stopTestMongo } = require('./helpers/mongoTestHelper');
const db = require('../src/config/db');
const { Student, Class, Session } = db.models;
const scheduleService = require('../src/services/scheduleService');
const tuitionService = require('../src/services/tuitionService');

before(async () => {
  await startTestMongo();
});

after(async () => {
  await stopTestMongo();
});

test('1. Tính học phí chuẩn xác: nhiều lớp, đổi giá giữa tháng, vắng/huỷ/chưa dạy = 0đ', async () => {
  const st1Doc = await Student.create({
    full_name: 'Nguyễn Minh Anh',
    grade: '12',
    parent_name: 'Chị Hương',
    parent_phone: '0912345678',
    status: 'active'
  });
  const st2Doc = await Student.create({
    full_name: 'Phạm Hoàng Quân',
    grade: '12',
    parent_name: 'Anh Tuấn',
    parent_phone: '0987654321',
    status: 'active'
  });
  const st1 = String(st1Doc._id);
  const st2 = String(st2Doc._id);

  const groupClsDoc = await Class.create({
    name: 'Hoá 12 Nhóm Tối',
    class_type: 'group',
    grade: '12',
    fee_per_session: 150000,
    start_date: '2026-12-01',
    status: 'active'
  });
  const oneOnOneClsDoc = await Class.create({
    name: 'Kèm 1-1 Chuyên đề Điện phân',
    class_type: 'one_on_one',
    grade: '12',
    fee_per_session: 300000,
    start_date: '2026-12-01',
    status: 'active'
  });
  const groupCls = String(groupClsDoc._id);
  const oneOnOneCls = String(oneOnOneClsDoc._id);

  // Buổi 1 (02/12, giá 150k): Minh Anh có mặt, Quân vắng
  const s1 = (
    await scheduleService.createSession({
      classId: groupCls,
      sessionDate: '2026-12-02',
      startTime: '18:00',
      endTime: '19:30',
      feeSnapshot: 150000
    })
  ).sessionId;
  await scheduleService.saveAttendance(s1, {
    topic: 'Este',
    records: [
      { studentId: st1, status: 'present' },
      { studentId: st2, status: 'absent' }
    ]
  });

  // Buổi 2 (09/12, giá 150k): Minh Anh VẮNG -> KHÔNG TÍNH TIỀN!
  const s2 = (
    await scheduleService.createSession({
      classId: groupCls,
      sessionDate: '2026-12-09',
      startTime: '18:00',
      endTime: '19:30',
      feeSnapshot: 150000
    })
  ).sessionId;
  await scheduleService.saveAttendance(s2, {
    topic: 'Lipit',
    records: [
      { studentId: st1, status: 'absent', note: 'Nghỉ thi học kỳ' },
      { studentId: st2, status: 'absent' }
    ]
  });

  // Buổi 3 (16/12, tăng giá lên 180k): Minh Anh có mặt
  const s3 = (
    await scheduleService.createSession({
      classId: groupCls,
      sessionDate: '2026-12-16',
      startTime: '18:00',
      endTime: '19:30',
      feeSnapshot: 180000
    })
  ).sessionId;
  await scheduleService.saveAttendance(s3, {
    topic: 'Cacbohiđrat',
    records: [
      { studentId: st1, status: 'present' },
      { studentId: st2, status: 'absent' }
    ]
  });

  // Buổi 4 (23/12, ĐÃ HUỶ): không tính tiền
  const s4 = (
    await scheduleService.createSession({
      classId: groupCls,
      sessionDate: '2026-12-23',
      startTime: '18:00',
      endTime: '19:30',
      feeSnapshot: 180000
    })
  ).sessionId;
  await scheduleService.cancelSession(s4, 'Cô bận');

  // Buổi 5 (30/12, CHƯA ĐIỂM DANH planned): không tính tiền
  await scheduleService.createSession({
    classId: groupCls,
    sessionDate: '2026-12-30',
    startTime: '18:00',
    endTime: '19:30',
    feeSnapshot: 180000
  });

  // Buổi 6 (20/12, lớp Kèm 1-1 giá 300k): Minh Anh có mặt
  const s6 = (
    await scheduleService.createSession({
      classId: oneOnOneCls,
      sessionDate: '2026-12-20',
      startTime: '09:00',
      endTime: '10:30',
      feeSnapshot: 300000
    })
  ).sessionId;
  await scheduleService.saveAttendance(s6, {
    topic: 'Điện phân dung dịch',
    records: [{ studentId: st1, status: 'present' }]
  });

  const sumRes = await tuitionService.summarizeMonth('2026-12');
  assert.equal(sumRes.createdCount, 1);
  assert.equal(sumRes.plannedSessionsCount, 1);

  const overview = await tuitionService.getMonthTuitionOverview('2026-12', 'https://hoaco.vn');
  assert.equal(overview.invoices.length, 1);

  const inv = overview.invoices[0];
  assert.equal(inv.student_name, 'Nguyễn Minh Anh');
  assert.equal(inv.total_sessions, 3);
  assert.equal(inv.total_amount, 630000);
  assert.equal(inv.items.length, 3);
  assert.equal(inv.zalo_chat_url, 'https://zalo.me/0912345678');
  assert.match(inv.zalo_message, /630\.000đ/);
});

test('2. Tổng kết lại giữ nguyên share_token & tiền đã đóng; khoá sổ chặn tính đè; phiếu công khai hiển thị STK mới bổ sung', async () => {
  const overview1 = await tuitionService.getMonthTuitionOverview('2026-12', 'https://hoaco.vn');
  const inv1 = overview1.invoices[0];
  const originalToken = inv1.share_token;

  await tuitionService.markZaloSent(inv1.id);
  await tuitionService.markInvoicePaidFull(inv1.id, {
    paymentMethod: 'transfer',
    note: 'Mẹ CK VCB'
  });

  const st1 = await Student.findOne({ full_name: 'Nguyễn Minh Anh' }).lean();
  const s30 = await Session.findOne({ session_date: '2026-12-30' }).lean();
  await scheduleService.saveAttendance(String(s30._id), {
    topic: 'Tổng ôn học kỳ 1',
    records: [{ studentId: String(st1._id), status: 'present' }]
  });

  const sum2 = await tuitionService.summarizeMonth('2026-12');
  assert.equal(sum2.updatedCount, 1);

  const overview2 = await tuitionService.getMonthTuitionOverview('2026-12', 'https://hoaco.vn');
  const inv2 = overview2.invoices[0];
  assert.equal(inv2.share_token, originalToken);
  assert.equal(inv2.total_sessions, 4);
  assert.equal(inv2.total_amount, 810000);
  assert.equal(inv2.paid_amount, 630000);
  assert.equal(inv2.remaining_amount, 180000);
  assert.equal(inv2.payment_status, 'partial');
  assert.ok(inv2.zalo_sent_at);

  await tuitionService.setMonthLock('2026-12', true);
  const sumLocked = await tuitionService.summarizeMonth('2026-12');
  assert.equal(sumLocked.skippedLockedCount, 1);

  await db.setSetting('bank_name', 'MB Bank');
  await db.setSetting('bank_account_no', '999988887777');

  const pub = await tuitionService.getPublicReceiptByToken(originalToken);
  assert.ok(pub);
  assert.equal(pub.invoice.total_amount, 810000);
  assert.equal(pub.settings.bank_name, 'MB Bank');
  assert.equal(pub.settings.bank_account_no, '999988887777');

  const newToken = await tuitionService.rotateShareToken(inv2.id);
  assert.notEqual(newToken, originalToken);
  assert.equal(await tuitionService.getPublicReceiptByToken(originalToken), null);
  assert.ok(await tuitionService.getPublicReceiptByToken(newToken));

  const csvBuf = await tuitionService.exportMonthCsvBuffer('2026-12');
  const csvStr = csvBuf.toString('utf8');
  assert.equal(csvStr.charCodeAt(0), 0xfeff);
  assert.match(csvStr, /Nguyễn Minh Anh/);
  assert.match(csvStr, /810000/);
});
