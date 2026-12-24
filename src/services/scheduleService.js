const db = require('../config/db');
const { Class, Enrollment, Session, Attendance, Invoice, Student } = db.models;
const { DAY_NAMES, todayISO, currentTimeHHMM } = require('../utils/format');

/**
 * Kiểm tra một buổi học dự kiến (planned) đã qua giờ dạy hay chưa (buổi đã dạy nhưng quên chưa bấm Dạy / Nghỉ)
 */
function isSessionPastDue(sessionDate, endTime, refDate = todayISO(), refHm = currentTimeHHMM()) {
  if (!sessionDate) return false;
  if (sessionDate < refDate) return true;
  if (sessionDate > refDate) return false;
  return String(endTime || '23:59') <= refHm;
}

/**
 * Tạo điều kiện lọc MongoDB chỉ lấy đúng các buổi ĐÃ QUA GIỜ DẠY mà quên chưa bấm Dạy / Nghỉ (status = 'planned').
 * Tuyệt đối không lấy buổi đã bấm Nghỉ (cancelled), buổi đã bấm Dạy (completed), hoặc buổi tương lai chưa học.
 */
function buildOverduePlannedQuery( { fromDate = null, toDate = null, classId = null } = {} ) {
  const today = todayISO();
  const nowHm = currentTimeHHMM();

  const pastOrTodayEnded = {
    $or: [
      { session_date: { $lt: today } },
      { session_date: today, end_time: { $lte: nowHm } }
    ]
  };

  const andClauses = [{ status: 'planned' }, pastOrTodayEnded];

  if (fromDate || toDate) {
    const rangeCond = {};
    if (fromDate) rangeCond.$gte = fromDate;
    if (toDate) rangeCond.$lte = toDate;
    andClauses.push({ session_date: rangeCond });
  }

  if (classId === 'trial') {
    andClauses.push({ class_id: null });
  } else if (classId && db.isValidId(classId)) {
    andClauses.push({ class_id: classId });
  }

  return { $and: andClauses };
}

/**
 * Dọn sạch mọi bản ghi điểm danh còn sót trên các buổi đã đánh dấu Nghỉ (status = 'cancelled')
 * Đảm bảo một khi đã bấm Nghỉ thì tuyệt đối không còn tính điểm danh hay học phí cho buổi đó.
 */
async function cleanupCancelledSessionAttendances() {
  const cancelledSessions = await Session.find({ status: 'cancelled' }).select('_id').lean();
  if (cancelledSessions.length === 0) return 0;
  const ids = cancelledSessions.map((s) => s._id);
  const delRes = await Attendance.deleteMany({ session_id: { $in: ids } });
  return Number(delRes.deletedCount || 0);
}

class BusinessError extends Error {
  constructor(message, code = 'BUSINESS_ERROR', details = null) {
    super(message);
    this.name = 'BusinessError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Kiểm tra chuỗi ngày chuẩn YYYY-MM-DD hợp lệ theo lịch thực tế
 */
function isValidISODate(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return false;
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/**
 * Kiểm tra chuỗi giờ chuẩn HH:MM (00:00 -> 23:59)
 */
function isValidTime(timeStr) {
  if (typeof timeStr !== 'string' || !/^\d{2}:\d{2}$/.test(timeStr)) {
    return false;
  }
  const [hh, mm] = timeStr.split(':').map(Number);
  return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59;
}

/**
 * Cộng/trừ số ngày trên chuỗi YYYY-MM-DD không bị lệch múi giờ
 */
function addDaysISO(dateStr, deltaDays) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Lấy thứ trong tuần (0 = Chủ nhật, 1 = Thứ 2, ..., 6 = Thứ 7) từ YYYY-MM-DD
 */
function getDayOfWeekISO(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/**
 * Tính khoảng tuần (Thứ 2 -> Chủ nhật) chứa ngày refDateStr
 */
function getWeekRange(refDateStr) {
  const base = isValidISODate(refDateStr) ? refDateStr : todayISO();
  const dow = getDayOfWeekISO(base); // 0=CN, 1=T2..6=T7
  const diffToMonday = dow === 0 ? -6 : 1 - dow;
  const monday = addDaysISO(base, diffToMonday);
  const sunday = addDaysISO(monday, 6);

  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = addDaysISO(monday, i);
    const dayIdx = getDayOfWeekISO(d);
    days.push({
      date: d,
      dayOfWeek: dayIdx,
      dayName: DAY_NAMES[dayIdx]
    });
  }

  return {
    monday,
    sunday,
    prevMonday: addDaysISO(monday, -7),
    nextMonday: addDaysISO(monday, 7),
    days
  };
}

/**
 * Tính ngày đầu tháng & cuối tháng từ chuỗi YYYY-MM
 */
function getMonthRange(monthKey) {
  if (typeof monthKey !== 'string' || !/^\d{4}-\d{2}$/.test(monthKey)) {
    throw new BusinessError('Tháng không hợp lệ (cần định dạng YYYY-MM).', 'INVALID_MONTH');
  }
  const [y, m] = monthKey.split('-').map(Number);
  if (m < 1 || m > 12) {
    throw new BusinessError('Tháng phải từ 01 đến 12.', 'INVALID_MONTH');
  }
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  const startDate = `${y}-${mm}-01`;
  const endDate = `${y}-${mm}-${String(lastDay).padStart(2, '0')}`;

  const prevDt = new Date(Date.UTC(y, m - 2, 1));
  const nextDt = new Date(Date.UTC(y, m, 1));
  const prevMonth = `${prevDt.getUTCFullYear()}-${String(prevDt.getUTCMonth() + 1).padStart(2, '0')}`;
  const nextMonth = `${nextDt.getUTCFullYear()}-${String(nextDt.getUTCMonth() + 1).padStart(2, '0')}`;

  return { monthKey, startDate, endDate, prevMonth, nextMonth };
}

/**
 * Hai khoảng giờ [startA, endA) và [startB, endB) giao nhau khi startA < endB && startB < endA
 * (Ca dạy nối tiếp nhau VD 18:00-19:30 và 19:30-21:00 KHÔNG bị tính là trùng giờ)
 */
function isTimeOverlap(startA, endA, startB, endB) {
  return startA < endB && startB < endA;
}

/**
 * Kiểm tra xem lớp học trong tháng tương ứng đã có hoá đơn bị khoá (chốt tháng) chưa
 */
async function assertClassMonthUnlocked(classId, sessionDate) {
  const monthKey = String(sessionDate || '').slice(0, 7);
  if (!monthKey || !db.isValidId(classId)) return;

  const cidStr = String(classId);
  const lockedInvoices = await Invoice.find({ month_key: monthKey, is_locked: 1 })
    .populate('student_id', 'full_name')
    .lean();

  if (lockedInvoices.length === 0) return;

  const enrolledDocs = await Enrollment.find({ class_id: cidStr }).select('student_id').lean();
  const enrolledStudentSet = new Set(enrolledDocs.map((e) => String(e.student_id)));

  for (const inv of lockedInvoices) {
    const invStudentId = inv.student_id?._id ? String(inv.student_id._id) : String(inv.student_id);
    const hasEnrollment = enrolledStudentSet.has(invStudentId);
    const hasInvoiceItem = Array.isArray(inv.items)
      && inv.items.some((it) => String(it.class_id) === cidStr);

    if (hasEnrollment || hasInvoiceItem) {
      const studentName = inv.student_id?.full_name || 'học sinh trong lớp';
      throw new BusinessError(
        `Tháng ${monthKey} đã khoá sổ học phí (học sinh ${studentName}). Vui lòng mở khoá tháng trước khi chỉnh sửa buổi học hoặc điểm danh.`,
        'MONTH_LOCKED'
      );
    }
  }
}

/**
 * Tìm các buổi dạy (chưa huỷ) bị trùng khung giờ trong cùng một ngày
 */
async function findSessionConflicts({ sessionDate, startTime, endTime, excludeSessionId = null }) {
  const query = {
    session_date: sessionDate,
    status: { $ne: 'cancelled' },
    start_time: { $lt: endTime },
    end_time: { $gt: startTime }
  };

  if (excludeSessionId && db.isValidId(excludeSessionId)) {
    query._id = { $ne: excludeSessionId };
  }

  const docs = await Session.find(query)
    .populate('class_id', 'name')
    .sort({ start_time: 1 })
    .lean();

  return docs.map((s) => ({
    id: String(s._id),
    class_id: s.class_id?._id ? String(s.class_id._id) : s.class_id ? String(s.class_id) : null,
    class_name: s.class_id?.name || s.custom_title || 'Lớp ngoài / Học thử',
    session_date: s.session_date,
    start_time: s.start_time,
    end_time: s.end_time,
    status: s.status
  }));
}

/**
 * Phát hiện trùng lịch cố định hằng tuần giữa các lớp đang dạy (status = 'active')
 */
async function findWeeklyScheduleConflicts() {
  const activeClasses = await Class.find({ status: 'active' })
    .select('name schedules')
    .lean();

  const rules = [];
  for (const cls of activeClasses) {
    for (const sc of cls.schedules || []) {
      rules.push({
        class_id: String(cls._id),
        class_name: cls.name,
        day_of_week: sc.day_of_week,
        start_time: sc.start_time,
        end_time: sc.end_time
      });
    }
  }

  rules.sort((a, b) => {
    if (a.day_of_week !== b.day_of_week) return a.day_of_week - b.day_of_week;
    return a.start_time.localeCompare(b.start_time);
  });

  const conflicts = [];
  for (let i = 0; i < rules.length; i++) {
    for (let j = i + 1; j < rules.length; j++) {
      const a = rules[i];
      const b = rules[j];
      if (a.day_of_week !== b.day_of_week) continue;
      if (isTimeOverlap(a.start_time, a.end_time, b.start_time, b.end_time)) {
        conflicts.push({
          dayOfWeek: a.day_of_week,
          dayName: DAY_NAMES[a.day_of_week],
          first: a,
          second: b
        });
      }
    }
  }
  return conflicts;
}

/**
 * Cập nhật đơn giá dự kiến cho các buổi CHƯA DẠY (status = 'planned') từ ngày chỉ định trở đi
 * Tuyệt đối không chạm vào các buổi đã điểm danh (status = 'completed')
 */
async function updateFuturePlannedSessionFees(classId, newFeePerSession, fromDate = todayISO()) {
  if (!db.isValidId(classId)) return 0;
  const res = await Session.updateMany(
    {
      class_id: classId,
      status: 'planned',
      session_date: { $gte: fromDate }
    },
    { $set: { fee_snapshot: newFeePerSession } }
  );
  return Number(res.modifiedCount || 0);
}

/**
 * Tự động sinh các buổi học từ lịch cố định hằng tuần trong khoảng [fromDate, toDate]
 * - Chống tạo trùng (idempotent): nếu lớp đã có buổi cùng ngày + giờ bắt đầu (kể cả đã huỷ) thì bỏ qua.
 * - Tôn trọng ngày bắt đầu lớp (start_date).
 * - Ghi nhận và trả về danh sách cảnh báo nếu trùng khung giờ với lớp khác.
 */
async function generateSessionsForRange({ fromDate, toDate, classId = null }) {
  if (!isValidISODate(fromDate) || !isValidISODate(toDate)) {
    throw new BusinessError('Khoảng ngày sinh lịch không hợp lệ.', 'INVALID_DATE');
  }
  if (fromDate > toDate) {
    throw new BusinessError('Ngày bắt đầu phải nhỏ hơn hoặc bằng ngày kết thúc.', 'INVALID_RANGE');
  }

  const [y1, m1, d1] = fromDate.split('-').map(Number);
  const [y2, m2, d2] = toDate.split('-').map(Number);
  const diffDays = Math.round(
    (Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / (24 * 60 * 60 * 1000)
  );
  if (diffDays > 93) {
    throw new BusinessError('Mỗi lần chỉ nên sinh lịch tối đa trong khoảng 3 tháng (93 ngày).', 'RANGE_TOO_LARGE');
  }

  const classQuery = { status: 'active' };
  if (classId) {
    if (!db.isValidId(classId)) {
      return { createdCount: 0, skippedExistingCount: 0, conflicts: [] };
    }
    classQuery._id = classId;
  }

  const activeClasses = await Class.find(classQuery)
    .select('name fee_per_session start_date schedules')
    .lean();

  if (activeClasses.length === 0) {
    return { createdCount: 0, skippedExistingCount: 0, conflicts: [] };
  }

  const classIds = activeClasses.map((c) => c._id);

  // Nạp sẵn toàn bộ buổi hiện có của các lớp này + toàn bộ buổi chưa huỷ trong khoảng ngày (chỉ 2 query thay vì N+1)
  const [existingClassSessions, allActiveSessionsInRange] = await Promise.all([
    Session.find({
      class_id: { $in: classIds },
      session_date: { $gte: fromDate, $lte: toDate }
    })
      .select('class_id session_date start_time is_makeup')
      .lean(),
    Session.find({
      session_date: { $gte: fromDate, $lte: toDate },
      status: { $ne: 'cancelled' }
    })
      .populate('class_id', 'name')
      .select('class_id custom_title session_date start_time end_time status')
      .lean()
  ]);

  const existingKeySet = new Set(
    existingClassSessions.map((s) => `${String(s.class_id)}|${s.session_date}|${s.start_time}`)
  );

  // Đếm số buổi cố định (không phải dạy bù) đã có của lớp trong từng ngày (kể cả buổi đã kéo đổi giờ hoặc đã bấm Nghỉ)
  // để không sinh đè thêm một buổi "Chưa điểm danh" trùng ngày đó nữa!
  const nonMakeupCountByClassDate = new Map();
  for (const s of existingClassSessions) {
    if (s.is_makeup) continue;
    const cdKey = `${String(s.class_id)}|${s.session_date}`;
    nonMakeupCountByClassDate.set(cdKey, (nonMakeupCountByClassDate.get(cdKey) || 0) + 1);
  }

  const activeByDate = new Map();
  for (const s of allActiveSessionsInRange) {
    if (!activeByDate.has(s.session_date)) activeByDate.set(s.session_date, []);
    activeByDate.get(s.session_date).push({
      id: String(s._id),
      class_id: s.class_id?._id ? String(s.class_id._id) : s.class_id ? String(s.class_id) : null,
      class_name: s.class_id?.name || s.custom_title || 'Lớp ngoài / Học thử',
      session_date: s.session_date,
      start_time: s.start_time,
      end_time: s.end_time,
      status: s.status
    });
  }

  // Sắp xếp sẵn lịch tuần của từng lớp một lần duy nhất ngoài vòng lặp ngày
  const preparedClasses = activeClasses.map((cls) => ({
    ...cls,
    sortedRules: [...(cls.schedules || [])].sort((a, b) => a.start_time.localeCompare(b.start_time))
  }));

  let skippedExistingCount = 0;
  const conflicts = [];
  const toInsert = [];

  let cursor = fromDate;
  while (cursor <= toDate) {
    const dow = getDayOfWeekISO(cursor);

    for (const cls of preparedClasses) {
      if (cls.start_date && cursor < cls.start_date) {
        continue;
      }

      const rulesToday = cls.sortedRules.filter((r) => r.day_of_week === dow);
      if (rulesToday.length === 0) continue;

      const cdKey = `${String(cls._id)}|${cursor}`;

      for (const rule of rulesToday) {
        const key = `${String(cls._id)}|${cursor}|${rule.start_time}`;
        const currentNonMakeupCount = nonMakeupCountByClassDate.get(cdKey) || 0;
        if (existingKeySet.has(key) || currentNonMakeupCount >= rulesToday.length) {
          skippedExistingCount++;
          continue;
        }

        const dayList = activeByDate.get(cursor) || [];
        const overlapping = dayList.filter((other) =>
          isTimeOverlap(rule.start_time, rule.end_time, other.start_time, other.end_time)
        );

        const newId = new db.mongoose.Types.ObjectId();
        toInsert.push({
          _id: newId,
          class_id: cls._id,
          session_date: cursor,
          start_time: rule.start_time,
          end_time: rule.end_time,
          fee_snapshot: cls.fee_per_session,
          status: 'planned',
          is_makeup: 0
        });

        existingKeySet.add(key);
        nonMakeupCountByClassDate.set(cdKey, (nonMakeupCountByClassDate.get(cdKey) || 0) + 1);
        if (!activeByDate.has(cursor)) activeByDate.set(cursor, []);
        activeByDate.get(cursor).push({
          id: String(newId),
          class_id: String(cls._id),
          class_name: cls.name,
          session_date: cursor,
          start_time: rule.start_time,
          end_time: rule.end_time,
          status: 'planned'
        });

        if (overlapping.length > 0) {
          conflicts.push({
            newSessionId: String(newId),
            className: cls.name,
            sessionDate: cursor,
            startTime: rule.start_time,
            endTime: rule.end_time,
            overlapsWith: overlapping
          });
        }
      }
    }

    cursor = addDaysISO(cursor, 1);
  }

  if (toInsert.length > 0) {
    await Session.insertMany(toInsert, { ordered: false });
  }

  return { createdCount: toInsert.length, skippedExistingCount, conflicts };
}

/**
 * Tạo một buổi dạy lẻ, buổi dạy bù hoặc buổi lớp ngoài / học thử (không cần tạo Lớp học trước)
 */
async function createSession({
  classId,
  isTrial = false,
  customTitle = '',
  location = '',
  sessionDate,
  startTime,
  endTime,
  isMakeup = false,
  feeSnapshot = null,
  topic = '',
  note = '',
  allowConflict = false
}) {
  const adhocMode = Boolean(isTrial) || !classId || String(classId).trim() === '' || String(classId) === 'trial';
  let cls = null;
  let cleanCustomTitle = String(customTitle || '').trim();
  let cleanLocation = String(location || '').trim();

  if (adhocMode) {
    if (!cleanCustomTitle) {
      throw new BusinessError(
        'Vui lòng nhập tên buổi học thử / lớp ngoài (VD: Học thử Hoá 10 — Em Nam).',
        'INVALID_CUSTOM_TITLE'
      );
    }
  } else {
    if (!db.isValidId(classId)) {
      throw new BusinessError('Không tìm thấy lớp học.', 'CLASS_NOT_FOUND');
    }
    cls = await Class.findById(classId).lean();
    if (!cls) {
      throw new BusinessError('Không tìm thấy lớp học.', 'CLASS_NOT_FOUND');
    }
  }

  if (!isValidISODate(sessionDate)) {
    throw new BusinessError('Ngày dạy không hợp lệ.', 'INVALID_DATE');
  }
  if (!isValidTime(startTime) || !isValidTime(endTime) || endTime <= startTime) {
    throw new BusinessError('Giờ kết thúc phải lớn hơn giờ bắt đầu.', 'INVALID_TIME');
  }

  if (cls) {
    await assertClassMonthUnlocked(classId, sessionDate);
  }

  const defaultFee = cls ? cls.fee_per_session : 0;
  const fee =
    feeSnapshot !== null && feeSnapshot !== undefined && String(feeSnapshot).trim() !== ''
      ? Number(String(feeSnapshot).replace(/[.,\s]/g, ''))
      : defaultFee;

  if (!Number.isInteger(fee) || fee < 0) {
    throw new BusinessError('Đơn giá buổi học không hợp lệ.', 'INVALID_FEE');
  }

  const conflicts = await findSessionConflicts({ sessionDate, startTime, endTime });
  if (conflicts.length > 0 && !allowConflict) {
    throw new BusinessError(
      `Trùng khung giờ với lớp "${conflicts[0].class_name}" (${conflicts[0].start_time}–${conflicts[0].end_time}).`,
      'SCHEDULE_CONFLICT',
      conflicts
    );
  }

  const created = await Session.create({
    class_id: cls ? cls._id : null,
    is_trial: adhocMode ? 1 : 0,
    custom_title: adhocMode ? cleanCustomTitle : '',
    location: adhocMode ? cleanLocation : '',
    session_date: sessionDate,
    start_time: startTime,
    end_time: endTime,
    fee_snapshot: fee,
    status: 'planned',
    is_makeup: !adhocMode && isMakeup ? 1 : 0,
    topic: String(topic || '').trim(),
    note: String(note || '').trim()
  });

  return {
    sessionId: String(created._id),
    conflicts
  };
}

/**
 * Đổi lịch / cập nhật thông tin buổi học
 */
async function updateSession(
  sessionId,
  { sessionDate, startTime, endTime, isMakeup, feeSnapshot, customTitle, location, topic, note, allowConflict = false }
) {
  if (!db.isValidId(sessionId)) {
    throw new BusinessError('Không tìm thấy buổi học.', 'SESSION_NOT_FOUND');
  }
  const existing = await Session.findById(sessionId);
  if (!existing) {
    throw new BusinessError('Không tìm thấy buổi học.', 'SESSION_NOT_FOUND');
  }

  const nextDate = sessionDate || existing.session_date;
  const nextStart = startTime || existing.start_time;
  const nextEnd = endTime || existing.end_time;

  if (!isValidISODate(nextDate)) {
    throw new BusinessError('Ngày dạy không hợp lệ.', 'INVALID_DATE');
  }
  if (!isValidTime(nextStart) || !isValidTime(nextEnd) || nextEnd <= nextStart) {
    throw new BusinessError('Giờ kết thúc phải lớn hơn giờ bắt đầu.', 'INVALID_TIME');
  }

  await assertClassMonthUnlocked(existing.class_id, existing.session_date);
  if (nextDate.slice(0, 7) !== existing.session_date.slice(0, 7)) {
    await assertClassMonthUnlocked(existing.class_id, nextDate);
  }

  const nextFee =
    feeSnapshot !== null && feeSnapshot !== undefined && String(feeSnapshot).trim() !== ''
      ? Number(String(feeSnapshot).replace(/[.,\s]/g, ''))
      : existing.fee_snapshot;

  if (!Number.isInteger(nextFee) || nextFee < 0) {
    throw new BusinessError('Đơn giá buổi học không hợp lệ.', 'INVALID_FEE');
  }

  if (existing.status !== 'cancelled') {
    const conflicts = await findSessionConflicts({
      sessionDate: nextDate,
      startTime: nextStart,
      endTime: nextEnd,
      excludeSessionId: sessionId
    });
    if (conflicts.length > 0 && !allowConflict) {
      throw new BusinessError(
        `Trùng khung giờ với lớp "${conflicts[0].class_name}" (${conflicts[0].start_time}–${conflicts[0].end_time}).`,
        'SCHEDULE_CONFLICT',
        conflicts
      );
    }
  }

  existing.session_date = nextDate;
  existing.start_time = nextStart;
  existing.end_time = nextEnd;
  existing.fee_snapshot = nextFee;
  if (isMakeup !== undefined && existing.class_id) existing.is_makeup = isMakeup ? 1 : 0;
  if (!existing.class_id && customTitle !== undefined && String(customTitle).trim() !== '') {
    existing.custom_title = String(customTitle).trim();
  }
  if (!existing.class_id && location !== undefined) {
    existing.location = String(location).trim();
  }
  if (topic !== undefined) existing.topic = String(topic).trim();
  if (note !== undefined) existing.note = String(note).trim();

  await existing.save();
  const obj = existing.toObject();
  return { ...obj, id: String(obj._id), class_id: obj.class_id ? String(obj.class_id) : null };
}

/**
 * Báo nghỉ / Huỷ buổi học (không tính tiền cho bất kỳ học sinh nào)
 */
async function cancelSession(sessionId, reasonNote = '') {
  if (!db.isValidId(sessionId)) {
    throw new BusinessError('Không tìm thấy buổi học.', 'SESSION_NOT_FOUND');
  }
  const existing = await Session.findById(sessionId);
  if (!existing) {
    throw new BusinessError('Không tìm thấy buổi học.', 'SESSION_NOT_FOUND');
  }

  await assertClassMonthUnlocked(existing.class_id, existing.session_date);

  const trimmedReason = String(reasonNote || '').trim();
  const nextNote = trimmedReason
    ? existing.note
      ? `${existing.note} | Huỷ: ${trimmedReason}`
      : `Huỷ: ${trimmedReason}`
    : existing.note;

  existing.status = 'cancelled';
  existing.note = nextNote;
  await existing.save();

  // Buổi đã đánh dấu Nghỉ thì xoá sạch điểm danh của buổi đó (không tính buổi học & không tính phí)
  await Attendance.deleteMany({ session_id: existing._id });
}

/**
 * Khôi phục buổi học đã huỷ
 */
async function restoreSession(sessionId, { allowConflict = false } = {}) {
  if (!db.isValidId(sessionId)) {
    throw new BusinessError('Không tìm thấy buổi học.', 'SESSION_NOT_FOUND');
  }
  const existing = await Session.findById(sessionId);
  if (!existing) {
    throw new BusinessError('Không tìm thấy buổi học.', 'SESSION_NOT_FOUND');
  }

  await assertClassMonthUnlocked(existing.class_id, existing.session_date);

  const conflicts = await findSessionConflicts({
    sessionDate: existing.session_date,
    startTime: existing.start_time,
    endTime: existing.end_time,
    excludeSessionId: sessionId
  });
  if (conflicts.length > 0 && !allowConflict) {
    throw new BusinessError(
      `Không thể khôi phục vì trùng giờ với lớp "${conflicts[0].class_name}" (${conflicts[0].start_time}–${conflicts[0].end_time}).`,
      'SCHEDULE_CONFLICT',
      conflicts
    );
  }

  const attCount = await Attendance.countDocuments({ session_id: sessionId });
  const targetStatus = attCount > 0 ? 'completed' : 'planned';

  existing.status = targetStatus;
  await existing.save();
  return targetStatus;
}

/**
 * Xoá hẳn buổi học dự kiến/đã huỷ (chặn xoá nếu đã điểm danh để giữ lịch sử)
 */
async function deleteSession(sessionId) {
  if (!db.isValidId(sessionId)) {
    throw new BusinessError('Không tìm thấy buổi học.', 'SESSION_NOT_FOUND');
  }
  const existing = await Session.findById(sessionId).lean();
  if (!existing) {
    throw new BusinessError('Không tìm thấy buổi học.', 'SESSION_NOT_FOUND');
  }
  if (existing.status === 'completed') {
    throw new BusinessError(
      'Buổi học đã điểm danh không thể xoá cứng. Bạn hãy chuyển sang trạng thái "Báo nghỉ / Huỷ buổi" nếu không tính phí.',
      'CANNOT_DELETE_COMPLETED'
    );
  }
  await assertClassMonthUnlocked(existing.class_id, existing.session_date);
  await Attendance.deleteMany({ session_id: sessionId });
  await Session.deleteOne({ _id: sessionId });
}

/**
 * Truy vấn danh sách buổi học trong khoảng [fromDate, toDate] kèm sĩ số điểm danh & cờ báo trùng giờ
 */
async function getSessionsInRange({ fromDate, toDate, classId = null, includeCancelled = true }) {
  const query = {
    session_date: { $gte: fromDate, $lte: toDate }
  };

  if (classId === 'trial') {
    query.class_id = null;
  } else if (classId) {
    if (!db.isValidId(classId)) return [];
    query.class_id = classId;
  }
  if (!includeCancelled) {
    query.status = { $ne: 'cancelled' };
  }

  const sessions = await Session.find(query)
    .populate('class_id', 'name class_type grade location')
    .sort({ session_date: 1, start_time: 1 })
    .lean();

  if (sessions.length === 0) return [];

  const sessionIds = sessions.map((s) => s._id);
  const classIds = Array.from(
    new Set(
      sessions
        .map((s) => (s.class_id ? String(s.class_id._id || s.class_id) : ''))
        .filter((cid) => db.isValidId(cid))
    )
  );

  const [attendances, activeEnrollments, allActiveInDates] = await Promise.all([
    Attendance.find({ session_id: { $in: sessionIds } })
      .select('session_id status')
      .lean(),
    classIds.length > 0
      ? Enrollment.find({ class_id: { $in: classIds }, status: 'active' })
          .select('class_id')
          .lean()
      : Promise.resolve([]),
    classId
      ? Session.find({
          session_date: { $gte: fromDate, $lte: toDate },
          status: { $ne: 'cancelled' }
        })
          .select('session_date start_time end_time')
          .lean()
      : Promise.resolve(null)
  ]);

  const attCountMap = new Map();
  for (const a of attendances) {
    const sid = String(a.session_id);
    if (!attCountMap.has(sid)) attCountMap.set(sid, { present: 0, absent: 0 });
    const entry = attCountMap.get(sid);
    if (a.status === 'present') entry.present++;
    else if (a.status === 'absent') entry.absent++;
  }

  const enrolledCountMap = new Map();
  for (const e of activeEnrollments) {
    const cid = String(e.class_id);
    enrolledCountMap.set(cid, (enrolledCountMap.get(cid) || 0) + 1);
  }

  const rows = sessions.map((s) => {
    const sid = String(s._id);
    const hasClass = Boolean(s.class_id && s.class_id._id);
    const cid = hasClass ? String(s.class_id._id) : null;
    const isCancelled = s.status === 'cancelled';
    const counts = isCancelled ? { present: 0, absent: 0 } : attCountMap.get(sid) || { present: 0, absent: 0 };
    return {
      ...s,
      id: sid,
      is_trial: !hasClass || Boolean(s.is_trial),
      class_id: cid,
      class_name: hasClass ? s.class_id.name : s.custom_title || 'Lớp ngoài / Học thử',
      class_type: hasClass ? s.class_id.class_type || 'group' : 'trial',
      grade: hasClass ? s.class_id.grade || '' : '',
      location: hasClass ? s.class_id.location || '' : s.location || '',
      present_count: counts.present,
      absent_count: counts.absent,
      active_enrolled_count: cid ? enrolledCountMap.get(cid) || 0 : 0
    };
  });

  const conflictSource = allActiveInDates
    ? allActiveInDates.map((x) => ({
        id: String(x._id),
        session_date: x.session_date,
        start_time: x.start_time,
        end_time: x.end_time
      }))
    : rows.filter((r) => r.status !== 'cancelled');

  const byDate = new Map();
  for (const item of conflictSource) {
    if (!byDate.has(item.session_date)) byDate.set(item.session_date, []);
    byDate.get(item.session_date).push(item);
  }

  for (const r of rows) {
    if (r.status === 'cancelled') {
      r.has_conflict = false;
      continue;
    }
    const sameDay = byDate.get(r.session_date) || [];
    r.has_conflict = sameDay.some(
      (other) =>
        other.id !== r.id &&
        isTimeOverlap(r.start_time, r.end_time, other.start_time, other.end_time)
    );
  }

  return rows;
}

/**
 * Lấy thông tin chi tiết 1 buổi dạy + danh sách học sinh điểm danh (roster)
 */
async function getSessionDetailWithRoster(sessionId) {
  if (!db.isValidId(sessionId)) return null;

  const sessionDoc = await Session.findById(sessionId)
    .populate('class_id', 'name class_type grade location fee_per_session')
    .lean();

  if (!sessionDoc) return null;

  const classObj = sessionDoc.class_id && sessionDoc.class_id._id ? sessionDoc.class_id : null;
  const classIdStr = classObj ? String(classObj._id) : null;
  const sidStr = String(sessionDoc._id);

  const session = {
    ...sessionDoc,
    id: sidStr,
    is_trial: !classObj || Boolean(sessionDoc.is_trial),
    class_id: classIdStr,
    class_name: classObj ? classObj.name : sessionDoc.custom_title || 'Lớp ngoài / Học thử',
    class_type: classObj ? classObj.class_type : 'trial',
    grade: classObj ? classObj.grade : '',
    location: classObj ? classObj.location : sessionDoc.location || '',
    current_class_fee: classObj ? classObj.fee_per_session : sessionDoc.fee_snapshot
  };

  const [enrollments, attendances] = await Promise.all([
    classIdStr ? Enrollment.find({ class_id: classIdStr }).lean() : Promise.resolve([]),
    Attendance.find({ session_id: sidStr }).lean()
  ]);

  const enrollByStudent = new Map();
  for (const e of enrollments) {
    enrollByStudent.set(String(e.student_id), e);
  }

  const attByStudent = new Map();
  for (const a of attendances) {
    attByStudent.set(String(a.student_id), a);
  }

  const targetStudentIds = new Set();
  for (const a of attendances) {
    targetStudentIds.add(String(a.student_id));
  }
  for (const e of enrollments) {
    const matchActive =
      e.status === 'active' && (!e.left_date || e.left_date >= session.session_date);
    const matchLeft =
      e.status === 'left' &&
      e.left_date &&
      e.left_date >= session.session_date &&
      e.joined_date <= session.session_date;
    if (matchActive || matchLeft) {
      targetStudentIds.add(String(e.student_id));
    }
  }

  const students =
    targetStudentIds.size > 0
      ? await Student.find({ _id: { $in: Array.from(targetStudentIds) } }).lean()
      : [];

  students.sort((a, b) => String(a.full_name).localeCompare(String(b.full_name), 'vi'));

  const roster = students.map((st) => {
    const stId = String(st._id);
    const e = enrollByStudent.get(stId);
    const a = attByStudent.get(stId);
    return {
      student_id: stId,
      full_name: st.full_name,
      grade: st.grade,
      student_phone: st.student_phone,
      parent_name: st.parent_name,
      parent_phone: st.parent_phone,
      enrollment_status: e ? e.status : null,
      joined_date: e ? e.joined_date : null,
      left_date: e ? e.left_date : null,
      recorded_status: a ? a.status : null,
      effective_status: a ? a.status : 'present',
      attendance_note: a ? a.note || '' : ''
    };
  });

  const conflicts =
    session.status !== 'cancelled'
      ? await findSessionConflicts({
          sessionDate: session.session_date,
          startTime: session.start_time,
          endTime: session.end_time,
          excludeSessionId: sidStr
        })
      : [];

  return {
    session,
    roster,
    conflicts
  };
}

/**
 * Lưu điểm danh của buổi học và chốt trạng thái buổi học = 'completed'
 * Quy tắc:
 * - Học sinh 'present' (Có mặt) -> tính tiền theo session.fee_snapshot
 * - Học sinh 'absent' (Vắng / buổi không dạy) -> KHÔNG tính tiền (0đ)
 */
async function saveAttendance(sessionId, { topic, note, feeSnapshot, records = [] }) {
  if (!db.isValidId(sessionId)) {
    throw new BusinessError('Không tìm thấy buổi học.', 'SESSION_NOT_FOUND');
  }
  const existing = await Session.findById(sessionId);
  if (!existing) {
    throw new BusinessError('Không tìm thấy buổi học.', 'SESSION_NOT_FOUND');
  }
  if (existing.status === 'cancelled') {
    throw new BusinessError(
      'Buổi học đang ở trạng thái Đã huỷ. Vui lòng khôi phục buổi học trước khi điểm danh.',
      'SESSION_CANCELLED'
    );
  }

  await assertClassMonthUnlocked(existing.class_id, existing.session_date);

  const nextFee =
    feeSnapshot !== null && feeSnapshot !== undefined && String(feeSnapshot).trim() !== ''
      ? Number(String(feeSnapshot).replace(/[.,\s]/g, ''))
      : existing.fee_snapshot;

  if (!Number.isInteger(nextFee) || nextFee < 0) {
    throw new BusinessError('Đơn giá buổi học không hợp lệ.', 'INVALID_FEE');
  }

  existing.status = 'completed';
  existing.fee_snapshot = nextFee;
  if (topic !== undefined) existing.topic = String(topic).trim();
  if (note !== undefined) existing.note = String(note).trim();
  await existing.save();

  let presentCount = 0;
  let absentCount = 0;
  const ops = [];

  for (const rec of records) {
    if (!db.isValidId(rec.studentId)) continue;
    const studentId = String(rec.studentId);
    const stStatus = rec.status === 'absent' ? 'absent' : 'present';
    const stNote = String(rec.note || '').trim();

    ops.push({
      updateOne: {
        filter: { session_id: existing._id, student_id: studentId },
        update: { $set: { status: stStatus, note: stNote } },
        upsert: true
      }
    });

    if (stStatus === 'present') presentCount++;
    else absentCount++;
  }

  if (ops.length > 0) {
    await Attendance.bulkWrite(ops);
  }

  return {
    sessionId: String(existing._id),
    presentCount,
    absentCount,
    feeSnapshot: nextFee
  };
}

/**
 * Đồng bộ buổi học dự kiến ngay sau khi Tạo mới hoặc Sửa lịch tuần của Lớp học:
 * - Xoá các buổi chưa điểm danh (planned, không phải dạy bù) từ hôm nay trở đi không còn khớp lịch mới.
 * - Tự động sinh sẵn lịch dạy cho tuần hiện tại và 60 ngày tiếp theo để mở Lịch là thấy ngay!
 */
async function syncClassScheduleSessions(classId) {
  if (!db.isValidId(classId)) return { createdCount: 0 };
  const cls = await Class.findById(classId).lean();
  if (!cls) return { createdCount: 0 };

  const today = todayISO();

  if (cls.status !== 'active') {
    await Session.deleteMany({
      class_id: cls._id,
      status: 'planned',
      is_makeup: 0,
      session_date: { $gt: today }
    });
    return { createdCount: 0 };
  }

  const rules = cls.schedules || [];
  const weekMonday = getWeekRange(today).monday;
  const futurePlanned = await Session.find({
    class_id: cls._id,
    status: 'planned',
    is_makeup: 0,
    session_date: { $gte: weekMonday }
  }).lean();

  const idsToDelete = [];
  const bulkUpdates = [];

  for (const s of futurePlanned) {
    const dow = getDayOfWeekISO(s.session_date);
    const matchedRule = rules.find(
      (r) => r.day_of_week === dow && r.start_time === s.start_time
    );
    if (!matchedRule || (cls.start_date && s.session_date < cls.start_date)) {
      idsToDelete.push(s._id);
    } else if (matchedRule.end_time !== s.end_time) {
      bulkUpdates.push({
        updateOne: {
          filter: { _id: s._id },
          update: {
            $set: {
              end_time: matchedRule.end_time,
              fee_snapshot: cls.fee_per_session
            }
          }
        }
      });
    }
  }

  if (idsToDelete.length > 0) {
    await Session.deleteMany({ _id: { $in: idsToDelete } });
  }
  if (bulkUpdates.length > 0) {
    await Session.bulkWrite(bulkUpdates);
  }

  if (rules.length === 0) return { createdCount: 0 };

  const genFrom = cls.start_date && cls.start_date > weekMonday ? cls.start_date : weekMonday;
  const genTo = addDaysISO(today, 60);
  if (genFrom > genTo) return { createdCount: 0 };

  return generateSessionsForRange({
    fromDate: genFrom,
    toDate: genTo,
    classId: String(cls._id)
  });
}

/**
 * Tự động đảm bảo các lớp đang dạy có lịch cố định đã được sinh buổi học khi người dùng mở xem Lịch / Tổng quan
 * (Chỉ tự sinh cho những tháng hiện tại/tương lai mà lớp đó chưa có bất kỳ buổi nào để không tạo lại buổi người dùng tự xoá)
 */
async function autoEnsureSessionsForRange({ fromDate, toDate, classId = null }) {
  if (!isValidISODate(fromDate) || !isValidISODate(toDate) || fromDate > toDate) return;

  const minMonth = todayISO().slice(0, 7);
  const maxAllowedDate = addDaysISO(todayISO(), 180);
  if (fromDate > maxAllowedDate) return;

  const months = new Set();
  let cur = fromDate;
  const cappedTo = toDate > maxAllowedDate ? maxAllowedDate : toDate;
  while (cur <= cappedTo) {
    const mk = cur.slice(0, 7);
    if (mk >= minMonth) months.add(mk);
    cur = addDaysISO(cur, 7);
  }
  const endMk = cappedTo.slice(0, 7);
  if (endMk >= minMonth) months.add(endMk);

  if (months.size === 0) return;

  const clsQuery = {
    status: 'active',
    'schedules.0': { $exists: true }
  };
  if (classId) {
    if (!db.isValidId(classId)) return;
    clsQuery._id = classId;
  }

  const activeClasses = await Class.find(clsQuery).select('_id').lean();
  if (activeClasses.length === 0) return;

  const sortedMonths = Array.from(months).sort();
  const overallStart = getMonthRange(sortedMonths[0]).startDate;
  const overallEnd = getMonthRange(sortedMonths[sortedMonths.length - 1]).endDate;
  const activeClassIds = activeClasses.map((c) => c._id);

  // Gom toàn bộ kiểm tra số buổi theo (class_id, YYYY-MM) vào 1 query duy nhất thay vì M*N countDocuments
  const existingPairs = await Session.aggregate([
    {
      $match: {
        class_id: { $in: activeClassIds },
        session_date: { $gte: overallStart, $lte: overallEnd }
      }
    },
    {
      $group: {
        _id: {
          class_id: '$class_id',
          mk: { $substrBytes: ['$session_date', 0, 7] }
        }
      }
    }
  ]);

  const hasSessionsSet = new Set(
    existingPairs.map((p) => `${String(p._id.class_id)}|${p._id.mk}`)
  );

  for (const mk of sortedMonths) {
    const { startDate, endDate } = getMonthRange(mk);
    for (const cls of activeClasses) {
      if (!hasSessionsSet.has(`${String(cls._id)}|${mk}`)) {
        await generateSessionsForRange({
          fromDate: startDate,
          toDate: endDate,
          classId: String(cls._id)
        });
      }
    }
  }
}

module.exports = {
  BusinessError,
  isValidISODate,
  isValidTime,
  isSessionPastDue,
  buildOverduePlannedQuery,
  cleanupCancelledSessionAttendances,
  addDaysISO,
  getDayOfWeekISO,
  getWeekRange,
  getMonthRange,
  isTimeOverlap,
  assertClassMonthUnlocked,
  findSessionConflicts,
  findWeeklyScheduleConflicts,
  updateFuturePlannedSessionFees,
  generateSessionsForRange,
  syncClassScheduleSessions,
  autoEnsureSessionsForRange,
  createSession,
  updateSession,
  cancelSession,
  restoreSession,
  deleteSession,
  getSessionsInRange,
  getSessionDetailWithRoster,
  saveAttendance
};
