const db = require('../config/db');
const { Student, Class, Enrollment, Invoice, Attendance } = db.models;
const { normalizePhone, todayISO } = require('../utils/format');

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function listStudents(req, res) {
  const q = String(req.query.q || '').trim();
  const status = ['active', 'inactive', 'all'].includes(req.query.status)
    ? req.query.status
    : 'active';
  const grade = String(req.query.grade || '').trim();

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

  const [studentDocs, activeClassDocs, activeCount, inactiveCount, totalCount] =
    await Promise.all([
      Student.find(filter).lean(),
      Class.find({ status: 'active' }).select('name class_type').lean(),
      Student.countDocuments({ status: 'active' }),
      Student.countDocuments({ status: 'inactive' }),
      Student.countDocuments({})
    ]);

  const studentIds = studentDocs.map((s) => s._id);
  const activeClassIds = activeClassDocs.map((c) => c._id);

  const activeClasses = activeClassDocs
    .map((c) => ({ ...c, id: String(c._id) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'vi'));

  const activeEnrollments =
    studentIds.length > 0 && activeClassIds.length > 0
      ? await Enrollment.find({
          student_id: { $in: studentIds },
          class_id: { $in: activeClassIds },
          status: 'active'
        })
          .select('student_id')
          .lean()
      : [];

  const classCountMap = new Map();
  for (const e of activeEnrollments) {
    const sid = String(e.student_id);
    classCountMap.set(sid, (classCountMap.get(sid) || 0) + 1);
  }

  const students = studentDocs
    .map((s) => ({
      ...s,
      id: String(s._id),
      active_classes_count: classCountMap.get(String(s._id)) || 0
    }))
    .sort((a, b) => {
      if (a.status !== b.status) return a.status.localeCompare(b.status);
      return a.full_name.localeCompare(b.full_name, 'vi');
    });

  return res.render('students/index', {
    title: 'Quản lý Học sinh',
    students,
    activeClasses,
    counts: {
      active_count: activeCount,
      inactive_count: inactiveCount,
      total_count: totalCount
    },
    filters: { q, status, grade }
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
        select: 'session_date start_time end_time class_id',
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

  const recentAttendances = attDocs
    .filter((a) => a.session_id && a.session_id.class_id)
    .map((a) => ({
      status: a.status,
      note: a.note,
      session_date: a.session_id.session_date,
      start_time: a.session_id.start_time,
      end_time: a.session_id.end_time,
      class_name: a.session_id.class_id.name
    }))
    .sort((a, b) => {
      if (a.session_date !== b.session_date) {
        return b.session_date.localeCompare(a.session_date);
      }
      return b.start_time.localeCompare(a.start_time);
    })
    .slice(0, 15);

  const fromClass = fromClassDoc
    ? { id: String(fromClassDoc._id), name: fromClassDoc.name }
    : null;

  return res.render('students/detail', {
    title: `Học sinh: ${student.full_name}`,
    student,
    enrollments,
    invoices,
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
