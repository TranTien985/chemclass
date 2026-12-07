const db = require('../config/db');
const { Class, Student, Enrollment, Session, Attendance } = db.models;
const { DAY_NAMES, todayISO, normalizePhone } = require('../utils/format');
const {
  getWeekRange,
  addDaysISO,
  updateFuturePlannedSessionFees,
  syncClassScheduleSessions,
  autoEnsureSessionsForRange
} = require('../services/scheduleService');

function toArray(val) {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function parseSchedules(body) {
  const days = toArray(body.schedule_day);
  const starts = toArray(body.schedule_start);
  const ends = toArray(body.schedule_end);

  const schedules = [];
  const errors = [];

  for (let i = 0; i < days.length; i++) {
    const dayStr = String(days[i] ?? '').trim();
    const start = String(starts[i] ?? '').trim();
    const end = String(ends[i] ?? '').trim();

    if (!dayStr && !start && !end) continue;

    const dayOfWeek = Number(dayStr);
    if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6) {
      errors.push(`Khung giờ dòng ${i + 1}: Thứ không hợp lệ.`);
      continue;
    }
    if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end)) {
      errors.push(`Khung giờ dòng ${i + 1}: Giờ học phải có dạng HH:MM.`);
      continue;
    }
    if (end <= start) {
      errors.push(`Khung giờ ${DAY_NAMES[dayOfWeek]}: Giờ kết thúc phải sau giờ bắt đầu.`);
      continue;
    }

    schedules.push({ day_of_week: dayOfWeek, start_time: start, end_time: end });
  }

  schedules.sort((a, b) => {
    if (a.day_of_week !== b.day_of_week) return a.day_of_week - b.day_of_week;
    return a.start_time.localeCompare(b.start_time);
  });

  return { schedules, errors };
}

function extractClassPayload(body) {
  const rawFee = String(body.fee_per_session || '').replace(/[.,\s]/g, '');
  const feePerSession = rawFee === '' ? NaN : Number(rawFee);
  const defaultStart = getWeekRange(todayISO()).monday;

  return {
    name: String(body.name || '').trim(),
    class_type: body.class_type === 'one_on_one' ? 'one_on_one' : 'group',
    grade: String(body.grade || '').trim(),
    fee_per_session: feePerSession,
    location: String(body.location || '').trim(),
    start_date: String(body.start_date || '').trim() || defaultStart,
    status: ['active', 'paused', 'completed'].includes(body.status) ? body.status : 'active',
    note: String(body.note || '').trim()
  };
}

async function listClasses(req, res) {
  const typeFilter = ['one_on_one', 'group', 'all'].includes(req.query.type)
    ? req.query.type
    : 'all';
  const statusFilter = ['active', 'paused', 'completed', 'all'].includes(req.query.status)
    ? req.query.status
    : 'active';

  const query = {};
  if (typeFilter !== 'all') query.class_type = typeFilter;
  if (statusFilter !== 'all') query.status = statusFilter;

  const classDocs = await Class.find(query).lean();
  const classIds = classDocs.map((c) => c._id);

  const activeEnrollments =
    classIds.length > 0
      ? await Enrollment.find({ class_id: { $in: classIds }, status: 'active' })
          .select('class_id student_id')
          .lean()
      : [];

  const studentSetByClass = new Map();
  for (const e of activeEnrollments) {
    const cid = String(e.class_id);
    if (!studentSetByClass.has(cid)) studentSetByClass.set(cid, new Set());
    studentSetByClass.get(cid).add(String(e.student_id));
  }

  const statusOrder = { active: 0, paused: 1, completed: 2 };
  const classes = classDocs
    .map((c) => ({
      ...c,
      id: String(c._id),
      student_count: studentSetByClass.get(String(c._id))?.size || 0,
      schedules: [...(c.schedules || [])].sort((a, b) => {
        if (a.day_of_week !== b.day_of_week) return a.day_of_week - b.day_of_week;
        return a.start_time.localeCompare(b.start_time);
      })
    }))
    .sort((a, b) => {
      const sa = statusOrder[a.status] ?? 2;
      const sb = statusOrder[b.status] ?? 2;
      if (sa !== sb) return sa - sb;
      return a.name.localeCompare(b.name, 'vi');
    });

  return res.render('classes/index', {
    title: 'Quản lý Lớp học',
    classes,
    filters: { type: typeFilter, status: statusFilter }
  });
}

async function getNewClass(req, res) {
  const activeStudentDocs = await Student.find({ status: 'active' })
    .select('full_name grade')
    .lean();
  const activeStudents = activeStudentDocs
    .map((s) => ({ id: String(s._id), full_name: s.full_name, grade: s.grade }))
    .sort((a, b) => a.full_name.localeCompare(b.full_name, 'vi'));

  return res.render('classes/form', {
    title: 'Tạo Lớp học mới',
    isEdit: false,
    cls: {
      name: '',
      class_type: 'group',
      grade: '12',
      fee_per_session: 150000,
      location: '',
      start_date: getWeekRange(todayISO()).monday,
      status: 'active',
      note: ''
    },
    schedules: [{ day_of_week: 2, start_time: '18:00', end_time: '19:30' }],
    activeStudents,
    selectedStudentIds: [],
    firstStudent: {
      full_name: '',
      school: '',
      student_phone: '',
      parent_name: '',
      parent_phone: '',
      note: ''
    },
    error: null
  });
}

async function postCreateClass(req, res) {
  const data = extractClassPayload(req.body);
  const { schedules, errors: scheduleErrors } = parseSchedules(req.body);
  const selectedStudentIds = toArray(req.body.student_ids)
    .map((x) => String(x || '').trim())
    .filter((x) => db.isValidId(x));

  const firstStudent = {
    full_name: String(req.body.first_student_name || '').trim(),
    school: String(req.body.first_student_school || '').trim(),
    student_phone: normalizePhone(req.body.first_student_phone || ''),
    parent_name: String(req.body.first_parent_name || '').trim(),
    parent_phone: normalizePhone(req.body.first_parent_phone || ''),
    note: String(req.body.first_student_note || '').trim()
  };

  let errorMsg = null;
  if (!data.name) {
    errorMsg = 'Vui lòng nhập tên lớp học.';
  } else if (!Number.isInteger(data.fee_per_session) || data.fee_per_session < 0) {
    errorMsg = 'Giá mỗi buổi phải là số nguyên không âm (VD: 150000).';
  } else if (scheduleErrors.length > 0) {
    errorMsg = scheduleErrors[0];
  }

  if (errorMsg) {
    const activeStudentDocs = await Student.find({ status: 'active' })
      .select('full_name grade')
      .lean();
    const activeStudents = activeStudentDocs
      .map((s) => ({ id: String(s._id), full_name: s.full_name, grade: s.grade }))
      .sort((a, b) => a.full_name.localeCompare(b.full_name, 'vi'));

    return res.status(400).render('classes/form', {
      title: 'Tạo Lớp học mới',
      isEdit: false,
      cls: { ...data, fee_per_session: req.body.fee_per_session || '' },
      schedules:
        schedules.length > 0
          ? schedules
          : [{ day_of_week: 2, start_time: '18:00', end_time: '19:30' }],
      activeStudents,
      selectedStudentIds,
      firstStudent,
      error: errorMsg
    });
  }

  const createdClass = await Class.create({
    ...data,
    schedules
  });
  const newClassId = String(createdClass._id);

  if (firstStudent.full_name) {
    const createdStudent = await Student.create({
      full_name: firstStudent.full_name,
      grade: data.grade,
      school: firstStudent.school,
      student_phone: firstStudent.student_phone,
      parent_name: firstStudent.parent_name,
      parent_phone: firstStudent.parent_phone,
      note: firstStudent.note,
      status: 'active'
    });
    selectedStudentIds.push(String(createdStudent._id));
  }

  const uniqueStudentIds = Array.from(new Set(selectedStudentIds));
  if (uniqueStudentIds.length > 0) {
    await Enrollment.bulkWrite(
      uniqueStudentIds.map((sid) => ({
        updateOne: {
          filter: { class_id: createdClass._id, student_id: sid },
          update: {
            $setOnInsert: {
              class_id: createdClass._id,
              student_id: sid,
              joined_date: data.start_date,
              status: 'active'
            }
          },
          upsert: true
        }
      }))
    );
  }

  // Tự động sinh sẵn các buổi học lên Lịch dạy ngay sau khi tạo lớp!
  const syncRes = await syncClassScheduleSessions(newClassId);

  req.flash(
    'success',
    `Đã tạo lớp "${data.name}" và tự động lên lịch ${syncRes.createdCount} buổi dạy sắp tới. Bây giờ bạn có thể thêm học sinh vào lớp ở bên dưới!`
  );
  return res.redirect(`/classes/${newClassId}`);
}

async function getClassDetail(req, res) {
  const id = String(req.params.id || '').trim();
  const clsDoc = db.isValidId(id) ? await Class.findById(id).lean() : null;
  if (!clsDoc) {
    req.flash('error', 'Không tìm thấy lớp học.');
    return res.redirect('/classes');
  }

  const cls = { ...clsDoc, id: String(clsDoc._id) };
  const today = todayISO();

  await autoEnsureSessionsForRange({
    fromDate: getWeekRange(today).monday,
    toDate: addDaysISO(today, 35),
    classId: id
  });

  const schedules = [...(clsDoc.schedules || [])].sort((a, b) => {
    if (a.day_of_week !== b.day_of_week) return a.day_of_week - b.day_of_week;
    return a.start_time.localeCompare(b.start_time);
  });

  const [enrollmentDocs, completedClassSessions, recentSessionDocs, allActiveStudentDocs] =
    await Promise.all([
      Enrollment.find({ class_id: id })
        .populate(
          'student_id',
          'full_name grade school student_phone parent_name parent_phone note'
        )
        .lean(),
      Session.find({ class_id: id, status: 'completed' }).select('_id').lean(),
      Session.find({
        class_id: id,
        session_date: { $gte: addDaysISO(today, -14), $lte: addDaysISO(today, 30) }
      })
        .sort({ session_date: 1, start_time: 1 })
        .limit(16)
        .lean(),
      Student.find({ status: 'active' }).select('full_name grade school parent_name').lean()
    ]);

  const completedSessionIds = completedClassSessions.map((s) => s._id);
  const recentSessionIds = recentSessionDocs.map((s) => s._id);

  const [completedAttendances, recentAttendances] = await Promise.all([
    completedSessionIds.length > 0
      ? Attendance.find({ session_id: { $in: completedSessionIds } })
          .select('student_id status')
          .lean()
      : Promise.resolve([]),
    recentSessionIds.length > 0
      ? Attendance.find({ session_id: { $in: recentSessionIds } })
          .select('session_id status')
          .lean()
      : Promise.resolve([])
  ]);

  const studentAttStats = new Map();
  for (const a of completedAttendances) {
    const sid = String(a.student_id);
    if (!studentAttStats.has(sid)) studentAttStats.set(sid, { present: 0, absent: 0 });
    const entry = studentAttStats.get(sid);
    if (a.status === 'present') entry.present++;
    else if (a.status === 'absent') entry.absent++;
  }

  const activeEnrolledStudentIds = new Set();
  const activeEnrollments = [];
  const leftEnrollments = [];

  for (const e of enrollmentDocs) {
    if (!e.student_id) continue;
    const st = e.student_id;
    const sid = String(st._id);

    if (e.status === 'active') {
      activeEnrolledStudentIds.add(sid);
      const stats = studentAttStats.get(sid) || { present: 0, absent: 0 };
      activeEnrollments.push({
        ...e,
        id: String(e._id),
        class_id: String(e.class_id),
        student_id: sid,
        full_name: st.full_name,
        grade: st.grade,
        school: st.school,
        student_phone: st.student_phone,
        parent_name: st.parent_name,
        parent_phone: st.parent_phone,
        note: st.note,
        present_count: stats.present,
        absent_count: stats.absent
      });
    } else if (e.status === 'left') {
      leftEnrollments.push({
        ...e,
        id: String(e._id),
        class_id: String(e.class_id),
        student_id: sid,
        full_name: st.full_name,
        grade: st.grade,
        parent_phone: st.parent_phone
      });
    }
  }

  activeEnrollments.sort((a, b) => a.full_name.localeCompare(b.full_name, 'vi'));
  leftEnrollments.sort((a, b) => {
    const dCmp = String(b.left_date || '').localeCompare(String(a.left_date || ''));
    if (dCmp !== 0) return dCmp;
    return a.full_name.localeCompare(b.full_name, 'vi');
  });

  const availableStudents = allActiveStudentDocs
    .filter((s) => !activeEnrolledStudentIds.has(String(s._id)))
    .map((s) => ({
      id: String(s._id),
      full_name: s.full_name,
      grade: s.grade,
      school: s.school,
      parent_name: s.parent_name
    }))
    .sort((a, b) => a.full_name.localeCompare(b.full_name, 'vi'));

  const recentAttStats = new Map();
  for (const a of recentAttendances) {
    const sessId = String(a.session_id);
    if (!recentAttStats.has(sessId)) recentAttStats.set(sessId, { present: 0, absent: 0 });
    const entry = recentAttStats.get(sessId);
    if (a.status === 'present') entry.present++;
    else if (a.status === 'absent') entry.absent++;
  }

  const classSessions = recentSessionDocs.map((s) => {
    const sid = String(s._id);
    const stats = recentAttStats.get(sid) || { present: 0, absent: 0 };
    return {
      ...s,
      id: sid,
      class_id: String(s.class_id),
      present_count: stats.present,
      absent_count: stats.absent
    };
  });

  return res.render('classes/detail', {
    title: `Lớp: ${cls.name}`,
    cls,
    schedules,
    activeEnrollments,
    leftEnrollments,
    availableStudents,
    classSessions
  });
}

async function getEditClass(req, res) {
  const id = String(req.params.id || '').trim();
  const clsDoc = db.isValidId(id) ? await Class.findById(id).lean() : null;
  if (!clsDoc) {
    req.flash('error', 'Không tìm thấy lớp học.');
    return res.redirect('/classes');
  }

  const schedules = [...(clsDoc.schedules || [])].sort((a, b) => {
    if (a.day_of_week !== b.day_of_week) return a.day_of_week - b.day_of_week;
    return a.start_time.localeCompare(b.start_time);
  });

  return res.render('classes/form', {
    title: `Sửa lớp: ${clsDoc.name}`,
    isEdit: true,
    cls: { ...clsDoc, id: String(clsDoc._id) },
    schedules:
      schedules.length > 0
        ? schedules
        : [{ day_of_week: 2, start_time: '18:00', end_time: '19:30' }],
    activeStudents: [],
    selectedStudentIds: [],
    firstStudent: null,
    error: null
  });
}

async function postUpdateClass(req, res) {
  const id = String(req.params.id || '').trim();
  const existing = db.isValidId(id) ? await Class.findById(id) : null;
  if (!existing) {
    req.flash('error', 'Không tìm thấy lớp học.');
    return res.redirect('/classes');
  }

  const data = extractClassPayload(req.body);
  const { schedules, errors: scheduleErrors } = parseSchedules(req.body);

  let errorMsg = null;
  if (!data.name) {
    errorMsg = 'Vui lòng nhập tên lớp học.';
  } else if (!Number.isInteger(data.fee_per_session) || data.fee_per_session < 0) {
    errorMsg = 'Giá mỗi buổi phải là số nguyên không âm.';
  } else if (scheduleErrors.length > 0) {
    errorMsg = scheduleErrors[0];
  }

  if (errorMsg) {
    return res.status(400).render('classes/form', {
      title: `Sửa lớp: ${existing.name}`,
      isEdit: true,
      cls: { ...data, id, fee_per_session: req.body.fee_per_session || '' },
      schedules:
        schedules.length > 0
          ? schedules
          : [{ day_of_week: 2, start_time: '18:00', end_time: '19:30' }],
      activeStudents: [],
      selectedStudentIds: [],
      firstStudent: null,
      error: errorMsg
    });
  }

  const oldFee = existing.fee_per_session;
  Object.assign(existing, { ...data, schedules });
  await existing.save();

  if (oldFee !== data.fee_per_session) {
    await updateFuturePlannedSessionFees(id, data.fee_per_session, todayISO());
  }

  await syncClassScheduleSessions(id);

  req.flash('success', `Đã cập nhật lớp "${data.name}" và đồng bộ lại Lịch dạy.`);
  return res.redirect(`/classes/${id}`);
}

/**
 * Tạo mới một học sinh và ghi danh thẳng vào lớp hiện tại
 */
async function postCreateStudentInClass(req, res) {
  const classId = String(req.params.id || '').trim();
  const cls = db.isValidId(classId) ? await Class.findById(classId).lean() : null;
  if (!cls) {
    req.flash('error', 'Không tìm thấy lớp học.');
    return res.redirect('/classes');
  }

  const fullName = String(req.body.full_name || '').trim();
  if (!fullName) {
    req.flash('error', 'Vui lòng nhập họ và tên học sinh.');
    return res.redirect(`/classes/${classId}`);
  }

  const newStudent = await Student.create({
    full_name: fullName,
    grade: String(req.body.grade || cls.grade || '').trim(),
    school: String(req.body.school || '').trim(),
    student_phone: normalizePhone(req.body.student_phone || ''),
    parent_name: String(req.body.parent_name || '').trim(),
    parent_phone: normalizePhone(req.body.parent_phone || ''),
    note: String(req.body.note || '').trim(),
    status: 'active'
  });

  await Enrollment.create({
    class_id: cls._id,
    student_id: newStudent._id,
    joined_date: cls.start_date || todayISO(),
    status: 'active'
  });

  req.flash('success', `Đã thêm học sinh "${fullName}" vào lớp "${cls.name}".`);
  return res.redirect(`/classes/${classId}`);
}

/**
 * Sửa thông tin học sinh ngay bên trong trang Quản lý Lớp học
 */
async function postUpdateStudentInClass(req, res) {
  const classId = String(req.params.id || '').trim();
  const studentId = String(req.params.studentId || '').trim();

  const existing = db.isValidId(studentId) ? await Student.findById(studentId) : null;
  if (!existing) {
    req.flash('error', 'Không tìm thấy học sinh.');
    return res.redirect(`/classes/${classId}`);
  }

  const fullName = String(req.body.full_name || '').trim();
  if (!fullName) {
    req.flash('error', 'Họ và tên học sinh không được để trống.');
    return res.redirect(`/classes/${classId}`);
  }

  existing.full_name = fullName;
  existing.grade = String(req.body.grade || '').trim();
  existing.school = String(req.body.school || '').trim();
  existing.student_phone = normalizePhone(req.body.student_phone || '');
  existing.parent_name = String(req.body.parent_name || '').trim();
  existing.parent_phone = normalizePhone(req.body.parent_phone || '');
  existing.note = String(req.body.note || '').trim();
  await existing.save();

  req.flash('success', `Đã cập nhật thông tin học sinh "${fullName}".`);
  return res.redirect(`/classes/${classId}`);
}

async function postAddStudentsToClass(req, res) {
  const classId = String(req.params.id || '').trim();
  const cls = db.isValidId(classId) ? await Class.findById(classId).lean() : null;
  if (!cls) {
    req.flash('error', 'Không tìm thấy lớp học.');
    return res.redirect('/classes');
  }

  const studentIds = Array.from(
    new Set(
      toArray(req.body.student_ids)
        .map((x) => String(x || '').trim())
        .filter((x) => db.isValidId(x))
    )
  );

  if (studentIds.length === 0) {
    req.flash('error', 'Vui lòng chọn ít nhất một học sinh để ghép vào lớp.');
    return res.redirect(`/classes/${classId}`);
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

  req.flash('success', `Đã ghép ${studentIds.length} học sinh vào lớp "${cls.name}".`);
  return res.redirect(`/classes/${classId}`);
}

async function postRemoveStudentFromClass(req, res) {
  const classId = String(req.params.id || '').trim();
  const studentId = String(req.params.studentId || '').trim();

  if (db.isValidId(classId) && db.isValidId(studentId)) {
    await Enrollment.updateOne(
      { class_id: classId, student_id: studentId },
      { $set: { status: 'left', left_date: todayISO() } }
    );
  }

  req.flash('success', 'Đã chuyển học sinh sang danh sách nghỉ lớp (vẫn giữ nguyên lịch sử điểm danh/học phí).');
  return res.redirect(`/classes/${classId}`);
}

async function postRejoinStudentToClass(req, res) {
  const classId = String(req.params.id || '').trim();
  const studentId = String(req.params.studentId || '').trim();

  if (db.isValidId(classId) && db.isValidId(studentId)) {
    await Enrollment.updateOne(
      { class_id: classId, student_id: studentId },
      { $set: { status: 'active', left_date: null, joined_date: todayISO() } }
    );
  }

  req.flash('success', 'Đã cho học sinh quay lại học lớp này.');
  return res.redirect(`/classes/${classId}`);
}

async function deleteClassesByIds(ids) {
  const validIds = Array.from(
    new Set((ids || []).map((x) => String(x || '').trim()).filter((x) => db.isValidId(x)))
  );
  if (validIds.length === 0) return 0;

  const sessionDocs = await Session.find({ class_id: { $in: validIds } })
    .select('_id')
    .lean();
  const sessionIds = sessionDocs.map((s) => s._id);

  await Promise.all([
    sessionIds.length > 0
      ? Attendance.deleteMany({ session_id: { $in: sessionIds } })
      : Promise.resolve(),
    Session.deleteMany({ class_id: { $in: validIds } }),
    Enrollment.deleteMany({ class_id: { $in: validIds } })
  ]);
  const res = await Class.deleteMany({ _id: { $in: validIds } });
  return Number(res.deletedCount || 0);
}

async function postDeleteClass(req, res) {
  const id = String(req.params.id || '').trim();
  const cls = db.isValidId(id) ? await Class.findById(id).select('name').lean() : null;
  if (!cls) {
    req.flash('error', 'Không tìm thấy lớp học.');
    return res.redirect('/classes');
  }

  await deleteClassesByIds([id]);
  req.flash('success', `Đã xoá lớp học "${cls.name}" cùng lịch dạy và điểm danh của lớp.`);
  return res.redirect('/classes');
}

async function postBulkActionClasses(req, res) {
  const action = String(req.body.action || '').trim();
  const rawIds = req.body.class_ids;
  const classIds = Array.from(
    new Set(
      (Array.isArray(rawIds) ? rawIds : rawIds ? [rawIds] : [])
        .map((x) => String(x || '').trim())
        .filter((x) => db.isValidId(x))
    )
  );

  if (classIds.length === 0) {
    req.flash('error', 'Vui lòng tích chọn ít nhất 1 lớp học.');
    return res.redirect('/classes');
  }

  if (action === 'delete') {
    const count = await deleteClassesByIds(classIds);
    req.flash('success', `Đã xoá vĩnh viễn ${count} lớp học cùng lịch dạy liên quan.`);
  } else if (action === 'set_active') {
    const upd = await Class.updateMany(
      { _id: { $in: classIds } },
      { $set: { status: 'active' } }
    );
    req.flash('success', `Đã chuyển ${upd.modifiedCount} lớp sang trạng thái Đang dạy.`);
  } else if (action === 'set_paused') {
    const upd = await Class.updateMany(
      { _id: { $in: classIds } },
      { $set: { status: 'paused' } }
    );
    req.flash('success', `Đã chuyển ${upd.modifiedCount} lớp sang trạng thái Tạm dừng.`);
  } else if (action === 'set_completed') {
    const upd = await Class.updateMany(
      { _id: { $in: classIds } },
      { $set: { status: 'completed' } }
    );
    req.flash('success', `Đã chuyển ${upd.modifiedCount} lớp sang trạng thái Đã kết thúc.`);
  } else {
    req.flash('error', 'Thao tác hàng loạt không hợp lệ.');
  }

  return res.redirect('/classes');
}

module.exports = {
  listClasses,
  getNewClass,
  postCreateClass,
  getClassDetail,
  getEditClass,
  postUpdateClass,
  postCreateStudentInClass,
  postUpdateStudentInClass,
  postAddStudentsToClass,
  postRemoveStudentFromClass,
  postRejoinStudentToClass,
  postDeleteClass,
  postBulkActionClasses
};
