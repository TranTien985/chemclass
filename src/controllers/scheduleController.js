const db = require('../config/db');
const { Class, Session } = db.models;
const { todayISO, currentMonthKey, formatDate } = require('../utils/format');
const scheduleService = require('../services/scheduleService');
const calendarExportService = require('../services/calendarExportService');
const tuitionService = require('../services/tuitionService');

async function buildCalendarFeedUrl(req) {
  const token = await calendarExportService.getOrCreateCalendarToken();
  const configured = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (configured) return `${configured}/calendar/${token}.ics`;
  const host = req.get('host');
  return host ? `${req.protocol}://${host}/calendar/${token}.ics` : `/calendar/${token}.ics`;
}

async function getSchedule(req, res) {
  const view = req.query.view === 'month' ? 'month' : 'week';
  const rawClassParam = String(req.query.classId || '').trim();
  const classId =
    rawClassParam === 'trial'
      ? 'trial'
      : db.isValidId(rawClassParam)
        ? rawClassParam
        : null;

  const [activeClassDocs, weeklyConflicts, calendarFeedUrl] = await Promise.all([
    Class.find({ status: 'active' }).select('name class_type fee_per_session').lean(),
    scheduleService.findWeeklyScheduleConflicts(),
    buildCalendarFeedUrl(req)
  ]);

  const activeClasses = activeClassDocs
    .map((c) => ({ ...c, id: String(c._id) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'vi'));

  if (view === 'month') {
    const rawMonth = /^\d{4}-\d{2}$/.test(String(req.query.month || ''))
      ? String(req.query.month)
      : currentMonthKey();
    const monthRange = scheduleService.getMonthRange(rawMonth);

    await scheduleService.autoEnsureSessionsForRange({
      fromDate: monthRange.startDate,
      toDate: monthRange.endDate,
      classId
    });
    const sessions = await scheduleService.getSessionsInRange({
      fromDate: monthRange.startDate,
      toDate: monthRange.endDate,
      classId
    });

    const groupedByDate = [];
    const map = new Map();
    for (const s of sessions) {
      if (!map.has(s.session_date)) {
        const entry = {
          date: s.session_date,
          dayOfWeek: scheduleService.getDayOfWeekISO(s.session_date),
          sessions: []
        };
        map.set(s.session_date, entry);
        groupedByDate.push(entry);
      }
      map.get(s.session_date).sessions.push(s);
    }

    return res.render('schedule/index', {
      title: 'Lịch dạy & Điểm danh',
      view: 'month',
      monthRange,
      weekRange: null,
      groupedByDate,
      sessions,
      activeClasses,
      selectedClassId: classId,
      weeklyConflicts,
      calendarFeedUrl,
      defaultGenFrom: monthRange.startDate,
      defaultGenTo: monthRange.endDate
    });
  }

  const refDate = scheduleService.isValidISODate(req.query.date)
    ? req.query.date
    : todayISO();
  const weekRange = scheduleService.getWeekRange(refDate);

  await scheduleService.autoEnsureSessionsForRange({
    fromDate: weekRange.monday,
    toDate: weekRange.sunday,
    classId
  });
  const sessions = await scheduleService.getSessionsInRange({
    fromDate: weekRange.monday,
    toDate: weekRange.sunday,
    classId
  });

  const sessionsByDay = new Map();
  for (const d of weekRange.days) {
    sessionsByDay.set(d.date, []);
  }
  for (const s of sessions) {
    if (sessionsByDay.has(s.session_date)) {
      sessionsByDay.get(s.session_date).push(s);
    }
  }

  const monthNow = scheduleService.getMonthRange(currentMonthKey());

  return res.render('schedule/index', {
    title: 'Lịch dạy & Điểm danh',
    view: 'week',
    weekRange,
    monthRange: null,
    sessionsByDay,
    sessions,
    activeClasses,
    selectedClassId: classId,
    weeklyConflicts,
    calendarFeedUrl,
    defaultGenFrom: monthNow.startDate,
    defaultGenTo: monthNow.endDate
  });
}

async function postGenerateSessions(req, res) {
  const fromDate = String(req.body.from_date || '').trim();
  const toDate = String(req.body.to_date || '').trim();
  const classId = db.isValidId(req.body.class_id) ? String(req.body.class_id).trim() : null;
  const redirectBack = String(req.body.redirect_to || '/schedule');

  try {
    const result = await scheduleService.generateSessionsForRange({ fromDate, toDate, classId });
    let msg = `Đã tự động tạo ${result.createdCount} buổi học`;
    if (result.skippedExistingCount > 0) {
      msg += ` (bỏ qua ${result.skippedExistingCount} buổi đã tồn tại)`;
    }
    msg += '.';
    if (result.conflicts.length > 0) {
      msg += ` Lưu ý: phát hiện ${result.conflicts.length} buổi bị trùng khung giờ (đã đánh dấu cảnh báo trên lịch).`;
    }
    req.flash('success', msg);
  } catch (err) {
    req.flash('error', err.message || 'Không thể sinh lịch tự động.');
  }

  return res.redirect(redirectBack);
}

async function postCreateSession(req, res) {
  const redirectBack = String(req.body.redirect_to || '/schedule');
  const isTrialMode =
    req.body.session_mode === 'trial' ||
    req.body.class_id === 'trial' ||
    !String(req.body.class_id || '').trim();
  try {
    const resCreate = await scheduleService.createSession({
      classId: isTrialMode ? null : req.body.class_id,
      isTrial: isTrialMode,
      customTitle: req.body.custom_title,
      location: req.body.location,
      feeSnapshot: req.body.fee_snapshot,
      sessionDate: String(req.body.session_date || '').trim(),
      startTime: String(req.body.start_time || '').trim(),
      endTime: String(req.body.end_time || '').trim(),
      isMakeup: !isTrialMode && (req.body.is_makeup === '1' || req.body.is_makeup === 'on'),
      topic: req.body.topic,
      note: req.body.note,
      allowConflict: req.body.allow_conflict === '1' || req.body.allow_conflict === 'on'
    });
    req.flash(
      'success',
      isTrialMode
        ? 'Đã thêm buổi học thử / lớp ngoài vào lịch.'
        : 'Đã thêm buổi học mới vào lịch.'
    );
    return res.redirect(`/schedule/sessions/${resCreate.sessionId}`);
  } catch (err) {
    req.flash('error', err.message || 'Không thể tạo buổi học.');
    return res.redirect(redirectBack);
  }
}

async function getSessionDetail(req, res) {
  const id = String(req.params.id || '').trim();
  const data = await scheduleService.getSessionDetailWithRoster(id);
  if (!data) {
    req.flash('error', 'Không tìm thấy buổi học.');
    return res.redirect('/schedule');
  }

  return res.render('schedule/session', {
    title: `Điểm danh: ${data.session.class_name}`,
    session: data.session,
    roster: data.roster,
    conflicts: data.conflicts,
    googleCalendarUrl: calendarExportService.buildGoogleCalendarEventUrl(data.session)
  });
}

async function postQuickSessionStatus(req, res) {
  const id = String(req.params.id || '').trim();
  const action = String(req.body.action || '').trim();
  const rawRedirect = String(req.body.redirect_to || '/schedule');
  const redirectBack = rawRedirect.startsWith('/') ? rawRedirect : '/schedule';
  const wantsJson = Boolean(req.headers.accept && req.headers.accept.includes('application/json'));

  try {
    const detail = await scheduleService.getSessionDetailWithRoster(id);
    if (!detail) {
      if (wantsJson) return res.status(404).json({ ok: false, message: 'Không tìm thấy buổi học.' });
      req.flash('error', 'Không tìm thấy buổi học.');
      return res.redirect(redirectBack);
    }

    if (action === 'cancel') {
      const wasCompleted = detail.session.status === 'completed';
      if (detail.session.status !== 'cancelled') {
        await scheduleService.cancelSession(id, 'Nghỉ');
        // Chỉ tổng kết lại học phí nếu buổi trước đó đã điểm danh (completed) và có học sinh
        if (wasCompleted && detail.roster.length > 0) {
          await tuitionService.summarizeMonth(detail.session.session_date.slice(0, 7));
        }
      }
      if (wantsJson) {
        return res.json({ ok: true, status: 'cancelled' });
      }
      req.flash(
        'success',
        `Đã tích Nghỉ buổi "${detail.session.class_name}" (${formatDate(detail.session.session_date)}) — 0đ.`
      );
    } else if (action === 'teach') {
      if (detail.session.status === 'cancelled') {
        await scheduleService.restoreSession(id, { allowConflict: true });
      }
      const records = detail.roster.map((r) => ({
        studentId: r.student_id,
        status: 'present',
        note: r.attendance_note || ''
      }));
      const result = await scheduleService.saveAttendance(id, { records });
      if (detail.roster.length > 0) {
        await tuitionService.summarizeMonth(detail.session.session_date.slice(0, 7));
      }
      if (wantsJson) {
        return res.json({
          ok: true,
          status: 'completed',
          presentCount: result.presentCount,
          totalCount: detail.roster.length,
          isTrial: Boolean(detail.session.is_trial)
        });
      }
      req.flash(
        'success',
        detail.session.is_trial && detail.roster.length === 0
          ? `Đã đánh dấu hoàn thành buổi "${detail.session.class_name}".`
          : `Đã điểm danh Dạy buổi "${detail.session.class_name}" (${result.presentCount} có mặt).`
      );
    } else {
      if (wantsJson) return res.status(400).json({ ok: false, message: 'Thao tác không hợp lệ.' });
      req.flash('error', 'Thao tác không hợp lệ.');
    }
  } catch (err) {
    if (wantsJson) {
      return res.status(400).json({ ok: false, message: err.message || 'Không thể cập nhật trạng thái.' });
    }
    req.flash('error', err.message || 'Không thể cập nhật trạng thái buổi học.');
  }

  return res.redirect(redirectBack);
}

async function postSaveAttendance(req, res) {
  const id = String(req.params.id || '').trim();
  const studentIdsRaw = req.body.student_ids;
  const studentIds = Array.isArray(studentIdsRaw)
    ? studentIdsRaw
    : studentIdsRaw
      ? [studentIdsRaw]
      : [];

  const records = studentIds.map((sid) => {
    const cleanSid = String(sid || '').trim();
    return {
      studentId: cleanSid,
      status: req.body[`status_${cleanSid}`] === 'absent' ? 'absent' : 'present',
      note: req.body[`note_${cleanSid}`] || ''
    };
  });

  try {
    const result = await scheduleService.saveAttendance(id, {
      topic: req.body.topic,
      note: req.body.note,
      feeSnapshot: req.body.fee_snapshot,
      records
    });
    const sessRow = db.isValidId(id)
      ? await Session.findById(id).select('session_date class_id is_trial').lean()
      : null;
    if (sessRow && sessRow.session_date) {
      await tuitionService.summarizeMonth(sessRow.session_date.slice(0, 7));
    }
    req.flash(
      'success',
      (!sessRow?.class_id || sessRow?.is_trial) && records.length === 0
        ? 'Đã lưu nội dung & chốt hoàn thành buổi học thử / lớp ngoài.'
        : `Đã lưu điểm danh: ${result.presentCount} có mặt, ${result.absentCount} vắng (không tính tiền).`
    );
  } catch (err) {
    req.flash('error', err.message || 'Không thể lưu điểm danh.');
  }

  return res.redirect(`/schedule/sessions/${id}`);
}

async function postUpdateSession(req, res) {
  const id = String(req.params.id || '').trim();
  try {
    const beforeDoc = db.isValidId(id)
      ? await Session.findById(id).select('session_date status').lean()
      : null;

    const updated = await scheduleService.updateSession(id, {
      sessionDate: String(req.body.session_date || '').trim(),
      startTime: String(req.body.start_time || '').trim(),
      endTime: String(req.body.end_time || '').trim(),
      isMakeup: req.body.is_makeup === '1' || req.body.is_makeup === 'on',
      feeSnapshot: req.body.fee_snapshot,
      customTitle: req.body.custom_title,
      location: req.body.location,
      allowConflict: req.body.allow_conflict === '1' || req.body.allow_conflict === 'on'
    });

    if (beforeDoc?.status === 'completed' || updated.status === 'completed') {
      const months = new Set();
      if (beforeDoc?.session_date) months.add(beforeDoc.session_date.slice(0, 7));
      if (updated.session_date) months.add(updated.session_date.slice(0, 7));
      for (const mk of months) {
        await tuitionService.summarizeMonth(mk);
      }
    }

    req.flash('success', 'Đã cập nhật thông tin & học phí buổi học.');
  } catch (err) {
    req.flash('error', err.message || 'Không thể cập nhật buổi học.');
  }
  return res.redirect(`/schedule/sessions/${id}`);
}

async function postMoveSession(req, res) {
  const id = String(req.params.id || '').trim();
  const targetDate = String(req.body.session_date || '').trim();
  const targetStart = String(req.body.start_time || '').trim();
  const targetEnd = String(req.body.end_time || '').trim();
  const allowConflict =
    req.body.allow_conflict === true ||
    req.body.allow_conflict === '1' ||
    req.body.allow_conflict === 'true';

  try {
    const beforeDoc = db.isValidId(id)
      ? await Session.findById(id).select('session_date status').lean()
      : null;

    const updated = await scheduleService.updateSession(id, {
      sessionDate: targetDate || undefined,
      startTime: targetStart || undefined,
      endTime: targetEnd || undefined,
      allowConflict
    });

    if (beforeDoc?.status === 'completed' || updated.status === 'completed') {
      const months = new Set();
      if (beforeDoc?.session_date) months.add(beforeDoc.session_date.slice(0, 7));
      if (updated.session_date) months.add(updated.session_date.slice(0, 7));
      for (const mk of months) {
        await tuitionService.summarizeMonth(mk);
      }
    }

    return res.json({
      ok: true,
      sessionId: updated.id,
      sessionDate: updated.session_date,
      startTime: updated.start_time,
      endTime: updated.end_time
    });
  } catch (err) {
    const status = err.code === 'SCHEDULE_CONFLICT' ? 409 : err.code === 'SESSION_NOT_FOUND' ? 404 : 400;
    return res.status(status).json({
      ok: false,
      code: err.code || 'MOVE_ERROR',
      message: err.message || 'Không thể chuyển lịch buổi học.'
    });
  }
}

async function postCancelSession(req, res) {
  const id = String(req.params.id || '').trim();
  try {
    await scheduleService.cancelSession(id, req.body.reason || '');
    const sessRow = db.isValidId(id)
      ? await Session.findById(id).select('session_date').lean()
      : null;
    if (sessRow && sessRow.session_date) {
      await tuitionService.summarizeMonth(sessRow.session_date.slice(0, 7));
    }
    req.flash('success', 'Đã báo nghỉ / huỷ buổi học này (không tính học phí).');
  } catch (err) {
    req.flash('error', err.message || 'Không thể huỷ buổi học.');
  }
  return res.redirect(`/schedule/sessions/${id}`);
}

async function postRestoreSession(req, res) {
  const id = String(req.params.id || '').trim();
  try {
    await scheduleService.restoreSession(id, {
      allowConflict: req.body.allow_conflict === '1'
    });
    const sessRow = db.isValidId(id)
      ? await Session.findById(id).select('session_date').lean()
      : null;
    if (sessRow && sessRow.session_date) {
      await tuitionService.summarizeMonth(sessRow.session_date.slice(0, 7));
    }
    req.flash('success', 'Đã khôi phục buổi học.');
  } catch (err) {
    req.flash('error', err.message || 'Không thể khôi phục buổi học.');
  }
  return res.redirect(`/schedule/sessions/${id}`);
}

async function postDeleteSession(req, res) {
  const id = String(req.params.id || '').trim();
  try {
    await scheduleService.deleteSession(id);
    req.flash('success', 'Đã xoá buổi học khỏi lịch.');
    return res.redirect('/schedule');
  } catch (err) {
    req.flash('error', err.message || 'Không thể xoá buổi học.');
    return res.redirect(`/schedule/sessions/${id}`);
  }
}

async function getDownloadIcs(req, res) {
  const classId = db.isValidId(req.query.classId) ? String(req.query.classId).trim() : null;
  const ics = await calendarExportService.buildIcsFeed({ classId });
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="lich-day-gia-su-hoa.ics"');
  return res.send(ics);
}

async function getPublicIcsFeed(req, res) {
  const token = String(req.params.token || '').trim();
  if (!(await calendarExportService.isValidCalendarToken(token))) {
    return res.status(404).send('Not found');
  }
  const ics = await calendarExportService.buildIcsFeed();
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  return res.send(ics);
}

async function postRotateCalendarToken(req, res) {
  await calendarExportService.rotateCalendarToken();
  req.flash('success', 'Đã tạo đường dẫn đăng ký Google Calendar mới (link cũ không còn hiệu lực).');
  return res.redirect('/schedule');
}

module.exports = {
  getSchedule,
  postGenerateSessions,
  postCreateSession,
  getSessionDetail,
  postQuickSessionStatus,
  postSaveAttendance,
  postUpdateSession,
  postMoveSession,
  postCancelSession,
  postRestoreSession,
  postDeleteSession,
  getDownloadIcs,
  getPublicIcsFeed,
  postRotateCalendarToken
};
