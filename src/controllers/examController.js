const db = require('../config/db');
const { Exam, ExamSubmission, Class } = db.models;
const examService = require('../services/examService');
const examParserService = require('../services/examParserService');

function getBaseOrigin(req) {
  const configured = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  const host = req.get('host');
  if (!host) return '';
  return `${req.protocol}://${host}`;
}

async function listExams(req, res) {
  const modeFilter = ['exam', 'practice', 'all'].includes(req.query.mode) ? req.query.mode : 'all';
  const gradeFilter = String(req.query.grade || '').trim();
  const searchQuery = String(req.query.q || '').trim().toLowerCase();
  const baseOrigin = getBaseOrigin(req);

  const allByGrade = await examService.listExamsWithStats({ mode: 'all', grade: gradeFilter });
  const counts = {
    all: allByGrade.length,
    exam: allByGrade.filter((e) => e.mode === 'exam').length,
    practice: allByGrade.filter((e) => e.mode === 'practice').length
  };

  let exams =
    modeFilter === 'all' ? allByGrade : allByGrade.filter((e) => e.mode === modeFilter);
  if (searchQuery) {
    exams = exams.filter((e) => String(e.title || '').toLowerCase().includes(searchQuery));
  }

  return res.render('exams/index', {
    title: 'Đề thi & Ôn tập online',
    filters: {
      mode: modeFilter,
      grade: gradeFilter,
      q: String(req.query.q || '').trim()
    },
    counts,
    exams: exams.map((e) => ({
      ...e,
      public_url: baseOrigin ? `${baseOrigin}/t/${e.share_token}` : `/t/${e.share_token}`
    }))
  });
}

async function getNewExam(req, res) {
  const initialMode = req.query.mode === 'practice' ? 'practice' : 'exam';

  return res.render('exams/editor', {
    title: 'Tạo đề thi / Ôn tập mới',
    isEdit: false,
    templates: examParserService.AZOTA_TEMPLATES,
    exam: {
      id: '',
      title: '',
      description: '',
      purpose: 'Kiểm tra thường xuyên',
      grade: 12,
      mode: initialMode,
      total_points: 10,
      duration_minutes: 45,
      is_open: true,
      shuffle_questions: false,
      shuffle_options: false,
      source_filename: '',
      questions: []
    }
  });
}

async function postParseFile(req, res) {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({
        ok: false,
        message: 'Vui lòng chọn file Word (.docx), PDF (.pdf) hoặc văn bản (.txt).'
      });
    }

    const result = await examParserService.parseExamFile({
      buffer: req.file.buffer,
      originalname: req.file.originalname
    });

    return res.json({
      ok: true,
      title: result.title || '',
      questions: result.questions || [],
      rawText: examParserService.serializeQuestionsToText(result.questions || []),
      method: result.method,
      warning: result.warning || null,
      filename: req.file.originalname
    });
  } catch (err) {
    return res.status(400).json({
      ok: false,
      message: err.message || 'Không thể đọc file đề thi.'
    });
  }
}

async function postCreateExam(req, res) {
  try {
    let parsedQuestions = [];
    if (typeof req.body.questions_json === 'string' && req.body.questions_json.trim()) {
      parsedQuestions = JSON.parse(req.body.questions_json);
    } else if (Array.isArray(req.body.questions)) {
      parsedQuestions = req.body.questions;
    }

    const created = await examService.createExam({
      title: req.body.title,
      description: req.body.description,
      purpose: req.body.purpose,
      grade: req.body.grade,
      mode: req.body.mode,
      total_points: req.body.total_points,
      duration_minutes: req.body.duration_minutes,
      is_open: req.body.is_open === '1' || req.body.is_open === 'on' || req.body.is_open === true,
      shuffle_questions:
        req.body.shuffle_questions === '1' ||
        req.body.shuffle_questions === 'on' ||
        req.body.shuffle_questions === true,
      shuffle_options:
        req.body.shuffle_options === '1' ||
        req.body.shuffle_options === 'on' ||
        req.body.shuffle_options === true,
      source_filename: req.body.source_filename || '',
      questions: parsedQuestions
    });

    req.flash('success', `Đã tạo đề "${created.title}" (${created.questions.length} câu)! Bạn có thể copy link gửi cho học sinh ngay bên dưới.`);
    return res.redirect(`/exams/${created.id}/results`);
  } catch (err) {
    req.flash('error', err.message || 'Không thể lưu đề thi.');
    return res.redirect('/exams/new');
  }
}

async function getEditExam(req, res) {
  const id = String(req.params.id || '').trim();
  const examDoc = db.isValidId(id) ? await Exam.findById(id).lean() : null;
  if (!examDoc) {
    req.flash('error', 'Không tìm thấy đề thi.');
    return res.redirect('/exams');
  }

  return res.render('exams/editor', {
    title: `Sửa đề: ${examDoc.title}`,
    isEdit: true,
    templates: examParserService.AZOTA_TEMPLATES,
    exam: { ...examDoc, id: String(examDoc._id) }
  });
}

async function postUpdateExam(req, res) {
  const id = String(req.params.id || '').trim();
  try {
    let parsedQuestions = [];
    if (typeof req.body.questions_json === 'string') {
      parsedQuestions = JSON.parse(req.body.questions_json || '[]');
    } else if (Array.isArray(req.body.questions)) {
      parsedQuestions = req.body.questions;
    }

    const updated = await examService.updateExam(id, {
      title: req.body.title,
      description: req.body.description,
      purpose: req.body.purpose,
      grade: req.body.grade,
      mode: req.body.mode,
      total_points: req.body.total_points,
      duration_minutes: req.body.duration_minutes,
      is_open: req.body.is_open === '1' || req.body.is_open === 'on' || req.body.is_open === true,
      shuffle_questions:
        req.body.shuffle_questions === '1' ||
        req.body.shuffle_questions === 'on' ||
        req.body.shuffle_questions === true,
      shuffle_options:
        req.body.shuffle_options === '1' ||
        req.body.shuffle_options === 'on' ||
        req.body.shuffle_options === true,
      source_filename: req.body.source_filename,
      questions: parsedQuestions
    });

    req.flash('success', `Đã cập nhật đề "${updated.title}".`);
    return res.redirect(`/exams/${id}/results`);
  } catch (err) {
    req.flash('error', err.message || 'Không thể cập nhật đề thi.');
    return res.redirect(`/exams/${id}/edit`);
  }
}

async function getOnlineConfig(req, res) {
  const id = String(req.params.id || '').trim();
  const examDoc = db.isValidId(id) ? await Exam.findById(id).lean() : null;
  if (!examDoc) {
    req.flash('error', 'Không tìm thấy đề thi.');
    return res.redirect('/exams');
  }

  const activeClasses = await Class.find({ status: 'active' }).select('name').sort({ name: 1 }).lean();
  const baseOrigin = getBaseOrigin(req);
  const publicUrl = baseOrigin
    ? `${baseOrigin}/t/${examDoc.share_token}`
    : `/t/${examDoc.share_token}`;

  return res.render('exams/online-config', {
    title: `Cấu hình Online: ${examDoc.title}`,
    exam: { ...examDoc, id: String(examDoc._id) },
    activeClasses,
    publicUrl
  });
}

async function postOnlineConfig(req, res) {
  const id = String(req.params.id || '').trim();
  const saveAction = String(req.body.save_action || 'publish');
  const isOpen = saveAction === 'draft' ? false : true;

  try {
    await examService.updateExamOnlineConfig(id, {
      title: req.body.title,
      grade: req.body.grade,
      purpose: req.body.purpose,
      mode: req.body.mode,
      duration_minutes: req.body.duration_minutes,
      open_at: req.body.open_at || null,
      close_at: req.body.close_at || null,
      access_type: req.body.access_type,
      allowed_class: req.body.allowed_class,
      exam_password: req.body.exam_password,
      anti_cheat: req.body.anti_cheat === '1' || req.body.anti_cheat === 'on',
      max_away_seconds: req.body.max_away_seconds,
      require_fullscreen:
        req.body.require_fullscreen === '1' || req.body.require_fullscreen === 'on',
      desktop_only: req.body.desktop_only === '1' || req.body.desktop_only === 'on',
      one_question_at_a_time:
        req.body.one_question_at_a_time === '1' || req.body.one_question_at_a_time === 'on',
      anti_capture_mode: req.body.anti_capture_mode,
      noise_strength: req.body.noise_strength,
      shuffle_questions: req.body.shuffle_questions === '1' || req.body.shuffle_questions === 'on',
      shuffle_options: req.body.shuffle_options === '1' || req.body.shuffle_options === 'on',
      max_attempts: req.body.max_attempts,
      score_display: req.body.score_display,
      answer_display: req.body.answer_display,
      hide_wrong_answers: req.body.hide_wrong_answers === '1' || req.body.hide_wrong_answers === 'on',
      allow_retry_wrong: req.body.allow_retry_wrong === '1' || req.body.allow_retry_wrong === 'on',
      hide_leaderboard: req.body.hide_leaderboard === '1' || req.body.hide_leaderboard === 'on',
      pre_exam_notice: req.body.pre_exam_notice,
      is_open: isOpen
    });

    req.flash(
      'success',
      isOpen ? 'Đã xuất bản cấu hình phòng thi Online!' : 'Đã lưu nháp (tạm đóng phòng thi).'
    );
    return res.redirect(`/exams/${id}/results`);
  } catch (err) {
    req.flash('error', err.message || 'Không thể lưu cấu hình.');
    return res.redirect(`/exams/${id}/config`);
  }
}

async function getPrintView(req, res) {
  const id = String(req.params.id || '').trim();
  const examDoc = db.isValidId(id) ? await Exam.findById(id).lean() : null;
  if (!examDoc) {
    req.flash('error', 'Không tìm thấy đề thi.');
    return res.redirect('/exams');
  }

  const questions = examDoc.questions || [];
  const part1 = questions.filter((q) => q.type === 'mcq');
  const part2 = questions.filter((q) => q.type === 'true_false');
  const part3 = questions.filter((q) => q.type === 'short_answer');

  return res.render('exams/print-view', {
    title: `In ấn & Phiếu OMR: ${examDoc.title}`,
    exam: { ...examDoc, id: String(examDoc._id) },
    part1,
    part2,
    part3,
    settings: await db.getSettingsMap()
  });
}

async function postToggleOpen(req, res) {
  const id = String(req.params.id || '').trim();
  const exam = db.isValidId(id) ? await Exam.findById(id) : null;
  if (!exam) {
    req.flash('error', 'Không tìm thấy đề thi.');
    return res.redirect('/exams');
  }
  exam.is_open = !exam.is_open;
  await exam.save();
  req.flash('success', exam.is_open ? 'Đã mở link làm bài.' : 'Đã đóng link làm bài.');
  const back = String(req.body.redirect_to || '/exams');
  return res.redirect(back.startsWith('/') ? back : '/exams');
}

async function postDeleteExam(req, res) {
  const id = String(req.params.id || '').trim();
  const exam = db.isValidId(id) ? await Exam.findById(id).select('title').lean() : null;
  if (!exam) {
    req.flash('error', 'Không tìm thấy đề thi.');
    return res.redirect('/exams');
  }
  await examService.deleteExam(id);
  req.flash('success', `Đã xoá đề "${exam.title}" cùng toàn bộ bài làm của học sinh.`);
  return res.redirect('/exams');
}

async function getExamResults(req, res) {
  const id = String(req.params.id || '').trim();
  const overview = await examService.getExamResultsOverview(id);
  if (!overview) {
    req.flash('error', 'Không tìm thấy đề thi.');
    return res.redirect('/exams');
  }

  const baseOrigin = getBaseOrigin(req);
  const publicUrl = baseOrigin
    ? `${baseOrigin}/t/${overview.exam.share_token}`
    : `/t/${overview.exam.share_token}`;

  return res.render('exams/results', {
    title: `Kết quả: ${overview.exam.title}`,
    exam: overview.exam,
    submissions: overview.submissions,
    summary: overview.summary,
    questionStats: overview.questionStats,
    publicUrl,
    formatDurationMMSS: examService.formatDurationMMSS
  });
}

async function getSubmissionDetail(req, res) {
  const examId = String(req.params.id || '').trim();
  const subId = String(req.params.submissionId || '').trim();

  if (!db.isValidId(examId) || !db.isValidId(subId)) {
    req.flash('error', 'Không tìm thấy bài làm.');
    return res.redirect('/exams');
  }

  const [examDoc, subDoc] = await Promise.all([
    Exam.findById(examId).lean(),
    ExamSubmission.findOne({ _id: subId, exam_id: examId }).lean()
  ]);

  if (!examDoc || !subDoc) {
    req.flash('error', 'Không tìm thấy bài làm.');
    return res.redirect(`/exams/${examId}/results`);
  }

  return res.render('exams/submission-detail', {
    title: `Bài làm: ${subDoc.student_name}`,
    exam: { ...examDoc, id: String(examDoc._id) },
    submission: { ...subDoc, id: String(subDoc._id) },
    formatDurationMMSS: examService.formatDurationMMSS
  });
}

async function postDeleteSubmission(req, res) {
  const examId = String(req.params.id || '').trim();
  const subId = String(req.params.submissionId || '').trim();
  if (db.isValidId(examId) && db.isValidId(subId)) {
    await ExamSubmission.deleteOne({ _id: subId, exam_id: examId });
    req.flash('success', 'Đã xoá lượt nộp bài (học sinh có thể làm lại nếu cần).');
  }
  return res.redirect(`/exams/${examId}/results`);
}

async function postRegrantAttempt(req, res) {
  const examId = String(req.params.id || '').trim();
  const subId = String(req.params.submissionId || '').trim();
  try {
    const info = await examService.regrantStudentAttempt(examId, subId);
    req.flash(
      'success',
      `Đã cấp thêm 1 lượt làm bài cho "${info.studentName}" (${info.className}). Bài nộp cũ vẫn được giữ nguyên làm bằng chứng.`
    );
  } catch (err) {
    req.flash('error', err.message || 'Không thể cấp lại lượt làm bài.');
  }
  return res.redirect(`/exams/${examId}/results`);
}

function getAntiCheatDemo(req, res) {
  return res.render('exams/anti-cheat-demo', {
    title: 'Thử nghiệm chống chụp đề bằng điện thoại'
  });
}

async function getExportResultsCsv(req, res) {
  const examId = String(req.params.id || '').trim();
  try {
    const buffer = await examService.exportResultsCsvBuffer(examId);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="ket-qua-de-thi-${examId}.csv"`);
    return res.send(buffer);
  } catch (err) {
    req.flash('error', err.message || 'Không thể xuất file Excel.');
    return res.redirect(`/exams/${examId}/results`);
  }
}

/* ==================== PUBLIC STUDENT ROUTES (/exam-room & /t/:token) ==================== */

async function getExamRoomPinPage(req, res) {
  const pin = String(req.query.pin || '').replace(/\D/g, '').trim();
  if (pin.length === 6) {
    const examDoc = await examService.findExamByPin(pin);
    if (examDoc) {
      return res.redirect(`/t/${examDoc.share_token}`);
    }
  }

  return res.render('exams/public-pin', {
    layout: false,
    title: 'Vào phòng thi bằng mã PIN',
    pin,
    error: pin ? `Không tìm thấy phòng thi với mã PIN "${pin}".` : null,
    settings: await db.getSettingsMap()
  });
}

async function postJoinByPin(req, res) {
  const pin = String(req.body.pin || '').replace(/\D/g, '').trim();
  const examDoc = await examService.findExamByPin(pin);
  if (!examDoc) {
    return res.status(404).render('exams/public-pin', {
      layout: false,
      title: 'Vào phòng thi bằng mã PIN',
      pin,
      error: `Không tìm thấy đề thi với mã PIN "${pin}". Vui lòng kiểm tra lại.`,
      settings: await db.getSettingsMap()
    });
  }
  return res.redirect(`/t/${examDoc.share_token}`);
}

async function getPublicExamPage(req, res) {
  const token = String(req.params.token || '').trim();
  const examDoc = await Exam.findOne({ share_token: token }).lean();

  if (!examDoc) {
    return res.status(404).render('errors/error', {
      layout: false,
      statusCode: 404,
      title: 'Không tìm thấy đề thi',
      message: 'Đường dẫn đề thi không tồn tại hoặc đã bị giáo viên xoá.'
    });
  }

  const safeExam = examService.sanitizeExamForStudent(examDoc);
  return res.render('exams/public-take', {
    layout: false,
    title: safeExam.title,
    exam: safeExam,
    isOpen: Boolean(examDoc.is_open),
    settings: await db.getSettingsMap()
  });
}

async function postCheckAttempt(req, res) {
  const token = String(req.params.token || '').trim();
  const examDoc = await Exam.findOne({ share_token: token }).lean();
  if (!examDoc) {
    return res.status(404).json({ ok: false, message: 'Không tìm thấy đề thi.' });
  }

  try {
    const started = await examService.startActiveAttempt(examDoc, {
      studentName: req.body.student_name,
      className: req.body.class_name,
      examPassword: req.body.exam_password
    });
    return res.json({
      ok: true,
      startedAt: started.startedAt,
      attemptToken: started.attemptToken
    });
  } catch (err) {
    const status = err.code === 'ALREADY_SUBMITTED' ? 200 : err.code === 'EXAM_CLOSED' ? 403 : 400;
    return res.status(status).json({
      ok: false,
      alreadySubmitted: err.code === 'ALREADY_SUBMITTED',
      resultUrl: err.details?.submissionId
        ? `/t/${token}/result/${err.details.submissionId}`
        : null,
      message: err.message
    });
  }
}

async function postExamHeartbeat(req, res) {
  const token = String(req.params.token || '').trim();
  try {
    const data = await examService.recordAttemptHeartbeat(token, {
      attemptToken: req.body.attempt_token,
      awaySeconds: req.body.away_seconds,
      tabSwitches: req.body.tab_switches,
      awayEvents: req.body.away_events,
      draftAnswers: req.body.draft_answers
    });
    return res.json(data);
  } catch (err) {
    return res.status(400).json({ ok: false, message: err.message || 'Heartbeat error' });
  }
}

async function postSubmitPublicExam(req, res) {
  const token = String(req.params.token || '').trim();

  try {
    let answersObj = {};
    if (typeof req.body.answers_json === 'string') {
      answersObj = JSON.parse(req.body.answers_json || '{}');
    } else if (req.body.answers && typeof req.body.answers === 'object') {
      answersObj = req.body.answers;
    }

    const submission = await examService.submitStudentExam({
      shareToken: token,
      studentName: req.body.student_name,
      className: req.body.class_name,
      examPassword: req.body.exam_password,
      answers: answersObj,
      startedAt: req.body.started_at,
      tabSwitches: req.body.tab_switches,
      attemptToken: req.body.attempt_token,
      awaySeconds: req.body.away_seconds,
      awayEvents: req.body.away_events,
      autoSubmittedReason: req.body.auto_submitted_reason
    });

    const resultUrl = `/t/${token}/result/${submission.id}`;
    if (req.headers.accept && req.headers.accept.includes('application/json')) {
      return res.json({ ok: true, submissionId: submission.id, resultUrl });
    }
    return res.redirect(resultUrl);
  } catch (err) {
    const status =
      err.code === 'EXAM_NOT_FOUND' ? 404 : err.code === 'ALREADY_SUBMITTED' ? 409 : 400;
    if (req.headers.accept && req.headers.accept.includes('application/json')) {
      return res.status(status).json({
        ok: false,
        code: err.code || 'SUBMIT_ERROR',
        message: err.message,
        resultUrl: err.details?.submissionId
          ? `/t/${token}/result/${err.details.submissionId}`
          : null
      });
    }
    return res.status(status).render('errors/error', {
      layout: false,
      statusCode: status,
      title: 'Không thể nộp bài',
      message: err.message
    });
  }
}

async function getPublicResultPage(req, res) {
  const token = String(req.params.token || '').trim();
  const subId = String(req.params.submissionId || '').trim();

  const examDoc = await Exam.findOne({ share_token: token }).lean();
  if (!examDoc || !db.isValidId(subId)) {
    return res.status(404).render('errors/error', {
      layout: false,
      statusCode: 404,
      title: 'Không tìm thấy kết quả bài làm',
      message: 'Đường dẫn kết quả không tồn tại.'
    });
  }

  const subDoc = await ExamSubmission.findOne({ _id: subId, exam_id: examDoc._id }).lean();
  if (!subDoc) {
    return res.status(404).render('errors/error', {
      layout: false,
      statusCode: 404,
      title: 'Không tìm thấy kết quả bài làm',
      message: 'Bài làm này không tồn tại hoặc đã bị giáo viên xoá.'
    });
  }

  const now = new Date();
  const isAfterClose = !examDoc.is_open || (examDoc.close_at && now > new Date(examDoc.close_at));
  const canShowScore =
    examDoc.score_display === 'after_submit' ||
    (examDoc.score_display === 'after_close' && isAfterClose) ||
    !examDoc.score_display;
  const canShowAnswers =
    examDoc.answer_display === 'after_submit' ||
    (examDoc.answer_display === 'after_close' && isAfterClose) ||
    !examDoc.answer_display;

  return res.render('exams/public-result', {
    layout: false,
    title: `Kết quả: ${examDoc.title}`,
    exam: { ...examDoc, id: String(examDoc._id) },
    submission: { ...subDoc, id: String(subDoc._id) },
    canShowScore,
    canShowAnswers,
    settings: await db.getSettingsMap(),
    formatDurationMMSS: examService.formatDurationMMSS
  });
}

module.exports = {
  listExams,
  getNewExam,
  postParseFile,
  postCreateExam,
  getEditExam,
  postUpdateExam,
  getOnlineConfig,
  postOnlineConfig,
  postToggleOpen,
  postDeleteExam,
  getExamResults,
  getSubmissionDetail,
  postDeleteSubmission,
  postRegrantAttempt,
  getAntiCheatDemo,
  getExportResultsCsv,
  getPublicExamPage,
  postCheckAttempt,
  postExamHeartbeat,
  postSubmitPublicExam,
  getPublicResultPage
};
