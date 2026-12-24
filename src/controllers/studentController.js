const db = require('../config/db');
const { Student, Class, Enrollment, Session, Invoice, Attendance } = db.models;
const {
  normalizePhone,
  todayISO,
  currentTimeHHMM,
  currentMonthKey,
  formatVND,
  formatDate
} = require('../utils/format');
const {
  getMonthRange,
  isSessionPastDue,
  cleanupCancelledSessionAttendances
} = require('../services/scheduleService');

const SHORT_DOW_LABELS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getIsoDow(isoDate) {
  const [y, m, d] = String(isoDate).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function formatShortDdMm(isoDate) {
  if (!isoDate || typeof isoDate !== 'string') return '';
  const parts = isoDate.split('-');
  return parts.length === 3 ? `${parts[2]}/${parts[1]}` : isoDate;
}

function isStudentEnrolledOnDate(enrollment, isoDate) {
  if (!enrollment) return false;
  if (enrollment.joined_date && isoDate < enrollment.joined_date) return false;
  if (enrollment.status === 'left' && enrollment.left_date && isoDate > enrollment.left_date) {
    return false;
  }
  return true;
}

async function listStudents(req, res) {
  const q = String(req.query.q || '').trim();
  const status = ['active', 'inactive', 'all'].includes(req.query.status)
    ? req.query.status
    : 'active';
  const grade = String(req.query.grade || '').trim();
  const selectedClassId =
    req.query.classId && db.isValidId(req.query.classId) ? String(req.query.classId).trim() : '';
  const monthKey = /^\d{4}-\d{2}$/.test(String(req.query.month || ''))
    ? String(req.query.month)
    : currentMonthKey();
  const monthRange = getMonthRange(monthKey);

  // Tự động xoá sạch mọi bản ghi điểm danh còn sót trên các buổi đã bấm Nghỉ (cancelled)
  await cleanupCancelledSessionAttendances();

  const refDate = todayISO();
  const refHm = currentTimeHHMM();

  const filter = {};
  if (status !== 'all') {
    filter.status = status;
  }
  if (grade) {
    filter.grade = grade;
  }
  if (q) {
    const regex = new RegExp(escapeRegex(q), 'i');
    filter.$or = [
      { full_name: regex },
      { school: regex },
      { student_phone: regex },
      { parent_name: regex },
      { parent_phone: regex }
    ];
  }

  const sessionQuery = {
    session_date: { $gte: monthRange.startDate, $lte: monthRange.endDate },
    status: { $ne: 'cancelled' }, // Buổi đã đánh dấu Nghỉ tuyệt đối không đưa vào điểm danh hay tính buổi
    class_id: selectedClassId ? selectedClassId : { $ne: null }
  };

  const [
    studentDocs,
    activeClassDocs,
    activeCount,
    inactiveCount,
    totalCount,
    monthSessionDocs,
    unpaidInvoiceDocs
  ] = await Promise.all([
    Student.find(filter).lean(),
    Class.find({ status: 'active' })
      .select('name class_type grade fee_per_session')
      .lean(),
    Student.countDocuments({ status: 'active' }),
    Student.countDocuments({ status: 'inactive' }),
    Student.countDocuments({}),
    Session.find(sessionQuery)
      .populate('class_id', 'name class_type fee_per_session')
      .sort({ session_date: 1, start_time: 1 })
      .lean(),
    Invoice.find({
      payment_status: { $ne: 'paid' },
      $expr: { $gt: ['$total_amount', '$paid_amount'] }
    })
      .select('student_id month_key total_amount paid_amount')
      .sort({ month_key: 1 })
      .lean()
  ]);

  const activeClasses = activeClassDocs
    .map((c) => ({ ...c, id: String(c._id) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'vi'));

  const selectedClass = selectedClassId
    ? activeClasses.find((c) => c.id === selectedClassId) ||
      (await Class.findById(selectedClassId).select('name class_type grade fee_per_session').lean())
    : null;

  const allMatchingStudentIds = studentDocs.map((s) => s._id);
  const monthSessionIds = monthSessionDocs.map((s) => s._id);

  const [allEnrollments, monthAttendances, allTimeAttAgg] =
    allMatchingStudentIds.length > 0
      ? await Promise.all([
          Enrollment.find({ student_id: { $in: allMatchingStudentIds } })
            .populate('class_id', 'name class_type fee_per_session status')
            .lean(),
          monthSessionIds.length > 0
            ? Attendance.find({
                session_id: { $in: monthSessionIds },
                student_id: { $in: allMatchingStudentIds }
              }).lean()
            : Promise.resolve([]),
          Attendance.aggregate([
            { $match: { student_id: { $in: allMatchingStudentIds } } },
            {
              $lookup: {
                from: 'sessions',
                localField: 'session_id',
                foreignField: '_id',
                as: 'sess'
              }
            },
            { $unwind: '$sess' },
            // Chỉ thống kê các buổi thực sự đã dạy (completed), bỏ qua hoàn toàn các buổi đã báo Nghỉ (cancelled)
            { $match: { 'sess.status': 'completed' } },
            {
              $group: {
                _id: { student_id: '$student_id', status: '$status' },
                count: { $sum: 1 }
              }
            }
          ])
        ])
      : [[], [], []];

  // Map enrollments theo học sinh
  const enrollmentsByStudent = new Map();
  const activeClassCountMap = new Map();
  for (const e of allEnrollments) {
    if (!e.class_id) continue;
    const sid = String(e.student_id);
    const cid = String(e.class_id._id || e.class_id);
    if (!enrollmentsByStudent.has(sid)) enrollmentsByStudent.set(sid, []);
    enrollmentsByStudent.get(sid).push({
      ...e,
      class_id_str: cid,
      class_name: e.class_id.name || '',
      class_type: e.class_id.class_type || 'group',
      fee_per_session: e.class_id.fee_per_session || 0,
      class_status: e.class_id.status || 'active'
    });
    if (e.status === 'active' && e.class_id.status === 'active') {
      activeClassCountMap.set(sid, (activeClassCountMap.get(sid) || 0) + 1);
    }
  }

  // Map điểm danh trong tháng: `${sessionId}_${studentId}` -> attendance
  const attMap = new Map();
  const studentsWithAttInSelectedClass = new Set();
  for (const a of monthAttendances) {
    const sessId = String(a.session_id);
    const sid = String(a.student_id);
    attMap.set(`${sessId}_${sid}`, a);
    if (selectedClassId) studentsWithAttInSelectedClass.add(sid);
  }

  // Map thống kê tích luỹ toàn khoá của từng học sinh
  const allTimeStatsMap = new Map();
  for (const row of allTimeAttAgg) {
    const sid = String(row._id.student_id);
    if (!allTimeStatsMap.has(sid)) allTimeStatsMap.set(sid, { present: 0, absent: 0 });
    const entry = allTimeStatsMap.get(sid);
    if (row._id.status === 'present') entry.present += row.count;
    else if (row._id.status === 'absent') entry.absent += row.count;
  }

  // Map các tháng còn chưa đóng học phí (VD: "Chưa đóng T11+T12")
  const unpaidMonthsMap = new Map();
  for (const inv of unpaidInvoiceDocs) {
    const sid = String(inv.student_id);
    const mNum = Number(String(inv.month_key || '').split('-')[1] || 0);
    if (!mNum) continue;
    if (!unpaidMonthsMap.has(sid)) unpaidMonthsMap.set(sid, []);
    const arr = unpaidMonthsMap.get(sid);
    const tag = `T${mNum}`;
    if (!arr.includes(tag)) arr.push(tag);
  }

  // Nếu đang lọc theo 1 lớp cụ thể: chỉ giữ các học sinh thuộc lớp đó (hoặc có điểm danh lớp đó trong tháng)
  let filteredStudentDocs = studentDocs;
  if (selectedClassId) {
    filteredStudentDocs = studentDocs.filter((s) => {
      const sid = String(s._id);
      if (studentsWithAttInSelectedClass.has(sid)) return true;
      const list = enrollmentsByStudent.get(sid) || [];
      return list.some((e) => e.class_id_str === selectedClassId && e.status === 'active');
    });
  }

  // Chuẩn hoá danh sách buổi học trong tháng:
  // 1. Buổi đã đánh dấu Nghỉ (cancelled) đã bị loại trừ hoàn toàn (không tính điểm danh, 0đ).
  // 2. Buổi tương lai chưa tới giờ dạy cũng KHÔNG đưa vào bảng thống kê điểm danh.
  // 3. Chỉ lấy: buổi Đã dạy (completed) VÀ buổi đã qua giờ dạy mà quên chưa bấm Dạy/Nghỉ (overdue planned).
  const monthSessions = monthSessionDocs
    .filter((s) => {
      if (!s.class_id) return false;
      if (s.status === 'completed') return true;
      if (s.status === 'planned') {
        return isSessionPastDue(s.session_date, s.end_time, refDate, refHm);
      }
      return false;
    })
    .map((s) => ({
      id: String(s._id),
      class_id: String(s.class_id._id || s.class_id),
      class_name: s.class_id.name || '',
      session_date: s.session_date,
      start_time: s.start_time,
      end_time: s.end_time,
      status: s.status, // 'completed' | 'planned' (chỉ những buổi đã qua giờ dạy mà quên chưa bấm)
      fee_snapshot: Number(s.fee_snapshot) || 0,
      topic: s.topic || ''
    }));

  // Xây dựng cột ngày trên bảng thống kê:
  // - Nếu lọc 1 lớp: mỗi cột là 1 buổi học của lớp đó trong tháng
  // - Nếu xem Tất cả lớp: mỗi cột là 1 ngày (YYYY-MM-DD) có buổi dạy trong tháng
  let dateColumns = [];
  if (selectedClassId) {
    dateColumns = monthSessions.map((s) => {
      const dow = getIsoDow(s.session_date);
      return {
        key: s.id,
        sessionId: s.id,
        date: s.session_date,
        dowLabel: SHORT_DOW_LABELS[dow],
        ddmm: formatShortDdMm(s.session_date),
        timeLabel: `${s.start_time}–${s.end_time}`,
        status: s.status
      };
    });
  } else {
    const uniqueDates = Array.from(new Set(monthSessions.map((s) => s.session_date))).sort();
    dateColumns = uniqueDates.map((isoDate) => {
      const dow = getIsoDow(isoDate);
      return {
        key: isoDate,
        sessionId: null,
        date: isoDate,
        dowLabel: SHORT_DOW_LABELS[dow],
        ddmm: formatShortDdMm(isoDate),
        timeLabel: ''
      };
    });
  }

  const sessionsByDate = new Map();
  for (const s of monthSessions) {
    if (!sessionsByDate.has(s.session_date)) sessionsByDate.set(s.session_date, []);
    sessionsByDate.get(s.session_date).push(s);
  }

  let grandTotalSessions = 0;
  let grandTotalTuition = 0;

  const students = filteredStudentDocs
    .map((s) => {
      const sid = String(s._id);
      const stEnrollments = enrollmentsByStudent.get(sid) || [];
      const enrollByClass = new Map();
      for (const e of stEnrollments) {
        enrollByClass.set(e.class_id_str, e);
      }

      let monthPaidSessions = 0;
      let monthFreeSessions = 0;
      let monthAbsentSessions = 0;
      let monthPlannedSessions = 0;
      let monthTuition = 0;
      const monthSessionDetails = [];

      // Duyệt toàn bộ buổi học trong tháng của học sinh này để tổng hợp số liệu chính xác
      for (const sess of monthSessions) {
        const att = attMap.get(`${sess.id}_${sid}`);
        const enr = enrollByClass.get(sess.class_id);
        const enrolledOnDate = isStudentEnrolledOnDate(enr, sess.session_date);

        if (!att && !enrolledOnDate) {
          continue;
        }

        const dowLabel = SHORT_DOW_LABELS[getIsoDow(sess.session_date)];
        if (sess.status === 'completed') {
          if (att && att.status === 'present') {
            if (sess.fee_snapshot > 0) {
              monthPaidSessions += 1;
              monthTuition += sess.fee_snapshot;
              monthSessionDetails.push({
                date: formatDate(sess.session_date),
                isoDate: sess.session_date,
                dowLabel,
                time: `${sess.start_time}–${sess.end_time}`,
                className: sess.class_name,
                topic: sess.topic,
                state: 'present',
                fee: sess.fee_snapshot,
                feeFormatted: formatVND(sess.fee_snapshot),
                note: att.note || ''
              });
            } else {
              monthFreeSessions += 1;
              monthSessionDetails.push({
                date: formatDate(sess.session_date),
                isoDate: sess.session_date,
                dowLabel,
                time: `${sess.start_time}–${sess.end_time}`,
                className: sess.class_name,
                topic: sess.topic,
                state: 'free',
                fee: 0,
                feeFormatted: '0đ (Không tính phí)',
                note: att.note || ''
              });
            }
          } else if (att && att.status === 'absent') {
            monthAbsentSessions += 1;
            monthSessionDetails.push({
              date: formatDate(sess.session_date),
              isoDate: sess.session_date,
              dowLabel,
              time: `${sess.start_time}–${sess.end_time}`,
              className: sess.class_name,
              topic: sess.topic,
              state: 'absent',
              fee: 0,
              feeFormatted: '0đ',
              note: att.note || ''
            });
          } else {
            monthFreeSessions += 1;
            monthSessionDetails.push({
              date: formatDate(sess.session_date),
              isoDate: sess.session_date,
              dowLabel,
              time: `${sess.start_time}–${sess.end_time}`,
              className: sess.class_name,
              topic: sess.topic,
              state: 'free',
              fee: 0,
              feeFormatted: '0đ (Không tính phí)',
              note: ''
            });
          }
        } else if (sess.status === 'planned' && enrolledOnDate) {
          monthPlannedSessions += 1;
          monthSessionDetails.push({
            date: formatDate(sess.session_date),
            isoDate: sess.session_date,
            dowLabel,
            time: `${sess.start_time}–${sess.end_time}`,
            className: sess.class_name,
            topic: sess.topic,
            state: 'planned',
            fee: 0,
            feeFormatted: 'Quên chưa bấm (0đ)',
            note: ''
          });
        }
      }

      // Tạo dữ liệu từng ô (cell) tương ứng với dateColumns để vẽ dấu tích như Ảnh 1
      const matrixCells = dateColumns.map((col) => {
        if (selectedClassId) {
          const sess = monthSessions.find((x) => x.id === col.sessionId);
          if (!sess) return { state: 'empty', tooltip: '' };
          const att = attMap.get(`${sess.id}_${sid}`);
          const enr = enrollByClass.get(sess.class_id);
          const enrolledOnDate = isStudentEnrolledOnDate(enr, sess.session_date);

          if (sess.status === 'completed') {
            if (att && att.status === 'present') {
              if (sess.fee_snapshot > 0) {
                return {
                  state: 'present',
                  count: 1,
                  tooltip: `${col.ddmm} (${sess.start_time}): Có mặt — ${formatVND(sess.fee_snapshot)}`
                };
              }
              return {
                state: 'free',
                count: 1,
                tooltip: `${col.ddmm} (${sess.start_time}): Không tính phí (0đ)`
              };
            }
            if (att && att.status === 'absent') {
              return {
                state: 'absent',
                count: 0,
                tooltip: `${col.ddmm} (${sess.start_time}): Vắng mặt${att.note ? ' (' + att.note + ')' : ''} — 0đ`
              };
            }
            return {
              state: 'free',
              count: 0,
              tooltip: `${col.ddmm}: Không tính phí / Chưa vào lớp`
            };
          }

          if (!enrolledOnDate) {
            return { state: 'free', count: 0, tooltip: `${col.ddmm}: Chưa vào lớp` };
          }
          return {
            state: 'planned',
            count: 0,
            sessionId: sess.id,
            tooltip: `${col.ddmm} (${sess.start_time}): Đã qua giờ dạy nhưng quên chưa bấm Dạy / Nghỉ (bấm để xác nhận)`
          };
        }

        // Chế độ xem Tất cả lớp: gộp theo ngày col.date
        const daySessList = sessionsByDate.get(col.date) || [];
        let presentPaid = 0;
        let presentFree = 0;
        let absentCnt = 0;
        let plannedCnt = 0;
        let plannedSessionId = '';
        const tips = [];

        for (const sess of daySessList) {
          const att = attMap.get(`${sess.id}_${sid}`);
          const enr = enrollByClass.get(sess.class_id);
          const enrolledOnDate = isStudentEnrolledOnDate(enr, sess.session_date);
          if (!att && !enrolledOnDate) continue;

          if (sess.status === 'completed') {
            if (att && att.status === 'present') {
              if (sess.fee_snapshot > 0) {
                presentPaid++;
                tips.push(`${sess.class_name} (${sess.start_time}): Có mặt — ${formatVND(sess.fee_snapshot)}`);
              } else {
                presentFree++;
                tips.push(`${sess.class_name} (${sess.start_time}): Không tính phí (0đ)`);
              }
            } else if (att && att.status === 'absent') {
              absentCnt++;
              tips.push(`${sess.class_name} (${sess.start_time}): Vắng — 0đ`);
            } else {
              presentFree++;
              tips.push(`${sess.class_name}: Không tính phí`);
            }
          } else if (sess.status === 'planned' && enrolledOnDate) {
            plannedCnt++;
            plannedSessionId = sess.id;
            tips.push(`${sess.class_name} (${sess.start_time}): Quên chưa bấm Dạy / Nghỉ`);
          }
        }

        if (presentPaid > 0) {
          return { state: 'present', count: presentPaid, tooltip: tips.join(' | ') };
        }
        if (presentFree > 0) {
          return { state: 'free', count: presentFree, tooltip: tips.join(' | ') };
        }
        if (absentCnt > 0) {
          return { state: 'absent', count: 0, tooltip: tips.join(' | ') };
        }
        if (plannedCnt > 0) {
          return { state: 'planned', count: 0, sessionId: plannedSessionId, tooltip: tips.join(' | ') };
        }
        return { state: 'empty', count: 0, tooltip: '' };
      });

      const allTime = allTimeStatsMap.get(sid) || { present: 0, absent: 0 };
      const allTimeTotal = allTime.present + allTime.absent;
      const attendanceRate =
        allTimeTotal > 0 ? Math.round((allTime.present / allTimeTotal) * 100) : 100;

      const activeClassNames = stEnrollments
        .filter((e) => e.status === 'active' && e.class_status === 'active')
        .map((e) => ({
          id: e.class_id_str,
          name: e.class_name,
          feeFormatted: formatVND(e.fee_per_session),
          type: e.class_type === 'one_on_one' ? '1-1' : 'Nhóm'
        }));

      const unpaidTags = unpaidMonthsMap.get(sid) || [];
      grandTotalSessions += monthPaidSessions;
      grandTotalTuition += monthTuition;

      return {
        ...s,
        id: sid,
        active_classes_count: activeClassCountMap.get(sid) || 0,
        active_classes_list: activeClassNames,
        unpaid_label: unpaidTags.length > 0 ? `Nợ ${unpaidTags.join('+')}` : '',
        month_paid_sessions: monthPaidSessions,
        month_free_sessions: monthFreeSessions,
        month_absent_sessions: monthAbsentSessions,
        month_planned_sessions: monthPlannedSessions,
        month_tuition: monthTuition,
        month_tuition_formatted: formatVND(monthTuition),
        matrix_cells: matrixCells,
        month_session_details: monthSessionDetails,
        all_time_present: allTime.present,
        all_time_absent: allTime.absent,
        attendance_rate: attendanceRate
      };
    })
    .sort((a, b) => {
      if (a.status !== b.status) return a.status.localeCompare(b.status);
      return a.full_name.localeCompare(b.full_name, 'vi');
    });

  const [yr, mo] = monthKey.split('-');
  const monthDisplay = `${mo}/${yr}`;

  return res.render('students/index', {
    title: 'Thống kê Buổi học & Học sinh',
    students,
    activeClasses,
    selectedClass: selectedClass ? { ...selectedClass, id: String(selectedClass._id || selectedClass.id) } : null,
    selectedClassId,
    monthKey,
    monthDisplay,
    monthRange,
    dateColumns,
    summaryTotals: {
      totalSessions: grandTotalSessions,
      totalTuition: grandTotalTuition
    },
    counts: {
      active_count: activeCount,
      inactive_count: inactiveCount,
      total_count: totalCount
    },
    filters: { q, status, grade, classId: selectedClassId, month: monthKey }
  });
}

function getNewStudent(req, res) {
  return res.render('students/form', {
    title: 'Thêm Học sinh mới',
    isEdit: false,
    student: {
      full_name: '',
      grade: '12',
      school: '',
      student_phone: '',
      parent_name: '',
      parent_phone: '',
      note: '',
      status: 'active'
    },
    error: null
  });
}

function extractStudentPayload(body) {
  return {
    full_name: String(body.full_name || '').trim(),
    grade: String(body.grade || '').trim(),
    school: String(body.school || '').trim(),
    student_phone: normalizePhone(body.student_phone || ''),
    parent_name: String(body.parent_name || '').trim(),
    parent_phone: normalizePhone(body.parent_phone || ''),
    note: String(body.note || '').trim(),
    status: body.status === 'inactive' ? 'inactive' : 'active'
  };
}

async function postCreateStudent(req, res) {
  const data = extractStudentPayload(req.body);

  if (!data.full_name) {
    return res.status(400).render('students/form', {
      title: 'Thêm Học sinh mới',
      isEdit: false,
      student: data,
      error: 'Vui lòng nhập họ và tên học sinh.'
    });
  }

  const created = await Student.create(data);

  req.flash('success', `Đã thêm học sinh "${data.full_name}".`);
  return res.redirect(`/students/${created._id}`);
}

async function getStudentDetail(req, res) {
  const id = String(req.params.id || '').trim();
  const studentDoc = db.isValidId(id) ? await Student.findById(id).lean() : null;

  if (!studentDoc) {
    req.flash('error', 'Không tìm thấy học sinh.');
    return res.redirect('/students');
  }

  const student = { ...studentDoc, id: String(studentDoc._id) };

  const [enrollmentDocs, invoiceDocs, attDocs, fromClassDoc] = await Promise.all([
    Enrollment.find({ student_id: id })
      .populate('class_id', 'name class_type fee_per_session status')
      .lean(),
    Invoice.find({ student_id: id }).sort({ month_key: -1 }).limit(12).lean(),
    Attendance.find({ student_id: id })
      .populate({
        path: 'session_id',
        select: 'session_date start_time end_time status fee_snapshot topic class_id',
        populate: { path: 'class_id', select: 'name' }
      })
      .lean(),
    req.query.fromClass && db.isValidId(req.query.fromClass)
      ? Class.findById(req.query.fromClass).select('name').lean()
      : Promise.resolve(null)
  ]);

  const enrollments = enrollmentDocs
    .filter((e) => e.class_id)
    .map((e) => ({
      ...e,
      id: String(e._id),
      class_id: String(e.class_id._id),
      student_id: String(e.student_id),
      class_name: e.class_id.name,
      class_type: e.class_id.class_type,
      fee_per_session: e.class_id.fee_per_session,
      class_status: e.class_id.status
    }))
    .sort((a, b) => {
      if (a.status !== b.status) return a.status.localeCompare(b.status);
      return a.class_name.localeCompare(b.class_name, 'vi');
    });

  const invoices = invoiceDocs.map((i) => ({ ...i, id: String(i._id) }));

  // Chỉ tính các buổi thực sự đã dạy (status === 'completed'); bỏ qua hoàn toàn các buổi đã đánh dấu Nghỉ (cancelled)
  const completedAtts = attDocs
    .filter((a) => a.session_id && a.session_id.status === 'completed' && a.session_id.class_id)
    .map((a) => ({
      status: a.status,
      note: a.note,
      session_date: a.session_id.session_date,
      start_time: a.session_id.start_time,
      end_time: a.session_id.end_time,
      topic: a.session_id.topic || '',
      fee_snapshot: Number(a.session_id.fee_snapshot) || 0,
      class_name: a.session_id.class_id.name
    }))
    .sort((a, b) => {
      if (a.session_date !== b.session_date) {
        return b.session_date.localeCompare(a.session_date);
      }
      return b.start_time.localeCompare(a.start_time);
    });

  let totalPresent = 0;
  let totalAbsent = 0;
  let totalFree = 0;
  const monthGroupMap = new Map();

  for (const a of completedAtts) {
    const mk = String(a.session_date || '').slice(0, 7);
    if (!monthGroupMap.has(mk)) {
      monthGroupMap.set(mk, {
        month_key: mk,
        present_paid: 0,
        present_free: 0,
        absent: 0,
        total_amount: 0
      });
    }
    const mg = monthGroupMap.get(mk);
    if (a.status === 'present') {
      totalPresent++;
      if (a.fee_snapshot > 0) {
        mg.present_paid++;
        mg.total_amount += a.fee_snapshot;
      } else {
        totalFree++;
        mg.present_free++;
      }
    } else {
      totalAbsent++;
      mg.absent++;
    }
  }

  const totalRecorded = totalPresent + totalAbsent;
  const attendanceStats = {
    totalPresent,
    totalPaidSessions: totalPresent - totalFree,
    totalFree,
    totalAbsent,
    attendanceRate: totalRecorded > 0 ? Math.round((totalPresent / totalRecorded) * 100) : 100,
    monthlyBreakdown: Array.from(monthGroupMap.values()).sort((a, b) =>
      b.month_key.localeCompare(a.month_key)
    )
  };

  const recentAttendances = completedAtts.slice(0, 20);

  const fromClass = fromClassDoc
    ? { id: String(fromClassDoc._id), name: fromClassDoc.name }
    : null;

  return res.render('students/detail', {
    title: `Học sinh: ${student.full_name}`,
    student,
    enrollments,
    invoices,
    attendanceStats,
    recentAttendances,
    fromClass
  });
}

async function getEditStudent(req, res) {
  const id = String(req.params.id || '').trim();
  const studentDoc = db.isValidId(id) ? await Student.findById(id).lean() : null;

  if (!studentDoc) {
    req.flash('error', 'Không tìm thấy học sinh.');
    return res.redirect('/students');
  }

  return res.render('students/form', {
    title: `Sửa học sinh: ${studentDoc.full_name}`,
    isEdit: true,
    student: { ...studentDoc, id: String(studentDoc._id) },
    error: null
  });
}

async function postUpdateStudent(req, res) {
  const id = String(req.params.id || '').trim();
  const existing = db.isValidId(id) ? await Student.findById(id) : null;
  if (!existing) {
    req.flash('error', 'Không tìm thấy học sinh.');
    return res.redirect('/students');
  }

  const data = extractStudentPayload(req.body);
  if (!data.full_name) {
    return res.status(400).render('students/form', {
      title: `Sửa học sinh: ${existing.full_name}`,
      isEdit: true,
      student: { ...data, id },
      error: 'Vui lòng nhập họ và tên học sinh.'
    });
  }

  Object.assign(existing, data);
  await existing.save();

  req.flash('success', `Đã cập nhật thông tin học sinh "${data.full_name}".`);
  return res.redirect(`/students/${id}`);
}

async function postToggleStatus(req, res) {
  const id = String(req.params.id || '').trim();
  const student = db.isValidId(id) ? await Student.findById(id) : null;
  if (!student) {
    req.flash('error', 'Không tìm thấy học sinh.');
    return res.redirect('/students');
  }

  const nextStatus = student.status === 'active' ? 'inactive' : 'active';
  student.status = nextStatus;
  await student.save();

  req.flash(
    'success',
    nextStatus === 'inactive'
      ? `Đã chuyển "${student.full_name}" sang trạng thái Đã nghỉ / Lưu trữ.`
      : `Đã kích hoạt lại học sinh "${student.full_name}".`
  );
  return res.redirect(`/students/${id}`);
}

async function deleteStudentsByIds(ids) {
  const validIds = Array.from(
    new Set((ids || []).map((x) => String(x || '').trim()).filter((x) => db.isValidId(x)))
  );
  if (validIds.length === 0) return 0;

  await Promise.all([
    Enrollment.deleteMany({ student_id: { $in: validIds } }),
    Attendance.deleteMany({ student_id: { $in: validIds } }),
    Invoice.deleteMany({ student_id: { $in: validIds } })
  ]);
  const res = await Student.deleteMany({ _id: { $in: validIds } });
  return Number(res.deletedCount || 0);
}

async function postDeleteStudent(req, res) {
  const id = String(req.params.id || '').trim();
  const student = db.isValidId(id) ? await Student.findById(id).select('full_name').lean() : null;
  if (!student) {
    req.flash('error', 'Không tìm thấy học sinh.');
    return res.redirect('/students');
  }

  await deleteStudentsByIds([id]);
  req.flash('success', `Đã xoá vĩnh viễn học sinh "${student.full_name}" cùng dữ liệu liên quan.`);
  return res.redirect('/students');
}

async function postBulkActionStudents(req, res) {
  const action = String(req.body.action || '').trim();
  const rawIds = req.body.student_ids;
  const studentIds = Array.from(
    new Set(
      (Array.isArray(rawIds) ? rawIds : rawIds ? [rawIds] : [])
        .map((x) => String(x || '').trim())
        .filter((x) => db.isValidId(x))
    )
  );

  if (studentIds.length === 0) {
    req.flash('error', 'Vui lòng tích chọn ít nhất 1 học sinh.');
    return res.redirect('/students');
  }

  if (action === 'delete') {
    const count = await deleteStudentsByIds(studentIds);
    req.flash(
      'success',
      `Đã xoá vĩnh viễn ${count} học sinh cùng dữ liệu điểm danh/học phí liên quan.`
    );
  } else if (action === 'set_inactive') {
    const upd = await Student.updateMany(
      { _id: { $in: studentIds } },
      { $set: { status: 'inactive' } }
    );
    req.flash('success', `Đã chuyển ${upd.modifiedCount} học sinh sang trạng thái Đã nghỉ.`);
  } else if (action === 'set_active') {
    const upd = await Student.updateMany(
      { _id: { $in: studentIds } },
      { $set: { status: 'active' } }
    );
    req.flash('success', `Đã kích hoạt lại ${upd.modifiedCount} học sinh sang Đang học.`);
  } else if (action === 'add_to_class') {
    const targetClassId = String(req.body.target_class_id || '').trim();
    const cls = db.isValidId(targetClassId)
      ? await Class.findById(targetClassId).select('name start_date').lean()
      : null;
    if (!cls) {
      req.flash('error', 'Vui lòng chọn lớp học hợp lệ để thêm học sinh.');
      return res.redirect('/students');
    }
    const joinDate = cls.start_date || todayISO();
    await Enrollment.bulkWrite(
      studentIds.map((sid) => ({
        updateOne: {
          filter: { class_id: cls._id, student_id: sid },
          update: {
            $set: {
              status: 'active',
              joined_date: joinDate,
              left_date: null
            }
          },
          upsert: true
        }
      }))
    );
    req.flash('success', `Đã thêm ${studentIds.length} học sinh vào lớp "${cls.name}".`);
  } else {
    req.flash('error', 'Thao tác hàng loạt không hợp lệ.');
  }

  return res.redirect('/students');
}

module.exports = {
  listStudents,
  getNewStudent,
  postCreateStudent,
  getStudentDetail,
  getEditStudent,
  postUpdateStudent,
  postToggleStatus,
  postDeleteStudent,
  postBulkActionStudents
};
