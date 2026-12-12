const crypto = require('node:crypto');
const db = require('../config/db');
const { Exam, ExamSubmission } = db.models;
const { BusinessError } = require('./scheduleService');

function generateExamToken() {
  return crypto.randomBytes(8).toString('hex');
}

function normalizeGrade(grade) {
  const n = Number(grade);
  return [6, 7, 8, 9, 10, 11, 12].includes(n) ? n : 12;
}

function normalizeStudentKey(studentName, className) {
  const clean = (s) =>
    String(s || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
  return `${clean(studentName)}|${clean(className)}`;
}

function roundScore(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function normalizeShortAnswer(val) {
  return String(val ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function parseFlexibleNumber(str) {
  const cleaned = String(str ?? '')
    .trim()
    .replace(/\s+/g, '')
    .replace(',', '.');
  if (!/^[-+]?(\d+(\.\d+)?|\.\d+)$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function isShortAnswerCorrect(userAnswer, correctAnswerSpec) {
  const userNorm = normalizeShortAnswer(userAnswer);
  if (!userNorm) return false;
  const acceptedList = String(correctAnswerSpec || '')
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);

  if (acceptedList.length === 0) return false;

  const userNum = parseFlexibleNumber(userNorm);
  for (const acc of acceptedList) {
    const accNorm = normalizeShortAnswer(acc);
    if (userNorm === accNorm) return true;
    if (userNum !== null) {
      const accNum = parseFlexibleNumber(accNorm);
      if (accNum !== null && Math.abs(userNum - accNum) < 1e-6) {
        return true;
      }
    }
  }
  return false;
}

function computeMatrixCounts(questions = []) {
  const matrix = { NB: 0, TH: 0, VD: 0, VDC: 0 };
  for (const q of questions) {
    const d = ['NB', 'TH', 'VD', 'VDC'].includes(q?.difficulty) ? q.difficulty : 'NB';
    matrix[d]++;
  }
  return matrix;
}

function deriveShowResultMode(scoreDisplay, answerDisplay) {
  if (scoreDisplay === 'none') return 'hidden';
  if (answerDisplay === 'after_submit') return 'score_and_answers';
  return 'score_only';
}

/**
 * Chuẩn hoá mảng câu hỏi từ form / JSON trước khi lưu MongoDB
 */
function normalizeQuestions(rawQuestions) {
  if (!Array.isArray(rawQuestions)) return [];

  const result = [];
  rawQuestions.forEach((raw) => {
    const content = String(raw?.content || '').trim();
    if (!content) return;

    const type = ['mcq', 'true_false', 'short_answer'].includes(raw?.type)
      ? raw.type
      : 'mcq';

    const difficulty = ['NB', 'TH', 'VD', 'VDC'].includes(String(raw?.difficulty || '').toUpperCase())
      ? String(raw.difficulty).toUpperCase()
      : 'NB';

    const defaultPoints = type === 'true_false' ? 1 : type === 'short_answer' ? 0.5 : 0.25;
    const parsedPoints = Number(String(raw?.points ?? defaultPoints).replace(',', '.'));
    const points =
      Number.isFinite(parsedPoints) && parsedPoints >= 0
        ? Math.round(parsedPoints * 10000) / 10000
        : defaultPoints;

    const q = {
      order: result.length + 1,
      source_question_id: db.isValidId(raw?.source_question_id) ? raw.source_question_id : null,
      type,
      difficulty,
      content,
      options: [],
      correct_index: 0,
      statements: [],
      correct_answer: '',
      explanation: String(raw?.explanation || '').trim(),
      points,
      needs_review: Boolean(raw?.needs_review)
    };

    if (type === 'mcq') {
      const opts = Array.isArray(raw.options)
        ? raw.options.map((o) => String(o ?? '').trim())
        : ['', '', '', ''];
      while (opts.length < 4) opts.push('');
      q.options = opts.slice(0, 6);
      const ci = Number(raw.correct_index);
      q.correct_index = Number.isInteger(ci) && ci >= 0 && ci < q.options.length ? ci : 0;
    } else if (type === 'true_false') {
      const rawStmts = Array.isArray(raw.statements) ? raw.statements : [];
      const stmts = rawStmts
        .map((st) => ({
          text: String(st?.text || '').trim(),
          is_true: st?.is_true === true || st?.is_true === 'true' || st?.is_true === '1'
        }))
        .filter((st) => st.text !== '' || rawStmts.length <= 4);
      while (stmts.length < 4) stmts.push({ text: '', is_true: false });
      q.statements = stmts.slice(0, 6);
    } else if (type === 'short_answer') {
      q.correct_answer = String(raw.correct_answer ?? '').trim();
    }

    if (raw?.clear_review) {
      q.needs_review = false;
    }

    result.push(q);
  });

  return result;
}

/**
 * Chấm điểm bài làm 100% trên server theo chuẩn Bộ GD&ĐT 2025
 * - Phần I (mcq): đúng = full points (mặc định 0.25đ)
 * - Phần II (true_false — 4 ý a, b, c, d): 1 ý = 10%, 2 ý = 25%, 3 ý = 50%, 4 ý = 100%
 * - Phần III (short_answer): so khớp số/chữ chuẩn hoá (dấu phẩy/chấm)
 */
function gradeExamSubmission(exam, rawAnswers = {}) {
  const questions = exam.questions || [];
  const gradedAnswers = [];
  let totalScore = 0;
  let maxScore = 0;
  let correctCount = 0;
  const partScores = { part1: 0, part2: 0, part3: 0 };

  questions.forEach((q, idx) => {
    const qMax = Number(q.points) || 0;
    maxScore += qMax;
    const ans = rawAnswers[idx] || rawAnswers[String(idx)] || {};

    if (q.type === 'mcq') {
      const sel =
        ans.selected_index !== undefined && ans.selected_index !== null && ans.selected_index !== ''
          ? Number(ans.selected_index)
          : null;
      const validSel = sel !== null && Number.isInteger(sel) && sel >= 0 ? sel : null;
      const isCorrect = validSel !== null && validSel === q.correct_index;
      const earned = isCorrect ? qMax : 0;
      totalScore += earned;
      partScores.part1 = roundScore(partScores.part1 + earned);
      if (isCorrect) correctCount++;

      gradedAnswers.push({
        question_index: idx,
        type: 'mcq',
        selected_index: validSel,
        tf_answers: [],
        text_answer: '',
        is_correct: isCorrect,
        earned_points: roundScore(earned),
        max_points: roundScore(qMax)
      });
    } else if (q.type === 'true_false') {
      const stmts = (q.statements || []).filter((s) => String(s.text || '').trim() !== '');
      const effectiveCount = stmts.length || (q.statements || []).length;
      const rawTf = Array.isArray(ans.tf_answers) ? ans.tf_answers : [];
      const normalizedTf = [];
      let matched = 0;

      for (let i = 0; i < (q.statements || []).length; i++) {
        const val = rawTf[i];
        let parsed = null;
        if (val === true || val === 'true' || val === '1') parsed = true;
        else if (val === false || val === 'false' || val === '0') parsed = false;
        normalizedTf.push(parsed);

        if (
          String(q.statements[i]?.text || '').trim() !== '' &&
          parsed !== null &&
          parsed === Boolean(q.statements[i].is_true)
        ) {
          matched++;
        }
      }

      let ratio = 0;
      if (effectiveCount === 4) {
        if (matched === 1) ratio = 0.1;
        else if (matched === 2) ratio = 0.25;
        else if (matched === 3) ratio = 0.5;
        else if (matched >= 4) ratio = 1;
      } else if (effectiveCount > 0) {
        ratio = matched / effectiveCount;
      }

      const earned = roundScore(qMax * ratio);
      const isCorrect = effectiveCount > 0 && matched === effectiveCount;
      totalScore += earned;
      partScores.part2 = roundScore(partScores.part2 + earned);
      if (isCorrect) correctCount++;

      gradedAnswers.push({
        question_index: idx,
        type: 'true_false',
        selected_index: null,
        tf_answers: normalizedTf,
        text_answer: '',
        is_correct: isCorrect,
        earned_points: earned,
        max_points: roundScore(qMax)
      });
    } else {
      const textAnswer = String(ans.text_answer ?? '').trim();
      const isCorrect = isShortAnswerCorrect(textAnswer, q.correct_answer);
      const earned = isCorrect ? qMax : 0;
      totalScore += earned;
      partScores.part3 = roundScore(partScores.part3 + earned);
      if (isCorrect) correctCount++;

      gradedAnswers.push({
        question_index: idx,
        type: 'short_answer',
        selected_index: null,
        tf_answers: [],
        text_answer: textAnswer,
        is_correct: isCorrect,
        earned_points: roundScore(earned),
        max_points: roundScore(qMax)
      });
    }
  });

  return {
    score: roundScore(totalScore),
    max_score: roundScore(maxScore),
    part_scores: partScores,
    correct_count: correctCount,
    total_questions: questions.length,
    answers: gradedAnswers
  };
}

/**
 * Tạo bản đề an toàn cho học sinh làm bài (TUYỆT ĐỐI không gửi đáp án đúng / giải thích xuống client)
 */
function sanitizeExamForStudent(exam) {
  return {
    id: String(exam._id || exam.id),
    title: exam.title,
    description: exam.description || '',
    purpose: exam.purpose || '',
    grade: exam.grade || 12,
    pin: exam.pin || '',
    mode: exam.mode,
    duration_minutes: Number(exam.duration_minutes) || 0,
    share_token: exam.share_token,
    requires_password: Boolean(exam.exam_password && exam.exam_password.trim()),
    allowed_class: exam.access_type === 'class' ? exam.allowed_class || '' : '',
    anti_cheat: exam.anti_cheat !== false,
    pre_exam_notice: exam.pre_exam_notice || '',
    shuffle_questions: Boolean(exam.shuffle_questions),
    shuffle_options: Boolean(exam.shuffle_options),
    total_questions: (exam.questions || []).length,
    max_score: roundScore((exam.questions || []).reduce((s, q) => s + (Number(q.points) || 0), 0)),
    questions: (exam.questions || []).map((q, idx) => ({
      index: idx,
      order: q.order || idx + 1,
      type: q.type,
      difficulty: q.difficulty || 'NB',
      content: q.content,
      points: q.points,
      options: q.type === 'mcq' ? q.options : [],
      statements:
        q.type === 'true_false'
          ? (q.statements || [])
              .map((st, sIdx) => ({ index: sIdx, text: st.text }))
              .filter((st) => st.text.trim() !== '')
          : []
    }))
  };
}

function bankDocToExamQuestion(doc, order) {
  return {
    order,
    source_question_id: doc._id,
    type: doc.type,
    difficulty: doc.difficulty || 'NB',
    content: doc.content,
    options: doc.options || [],
    correct_index: doc.correct_index || 0,
    statements: doc.statements || [],
    correct_answer: doc.correct_answer || '',
    explanation: doc.explanation || '',
    points: doc.type === 'true_false' ? 1.0 : doc.type === 'short_answer' ? 0.5 : 0.25,
    needs_review: false
  };
}

async function listExamsWithStats({ mode = 'all', grade = '' } = {}) {
  const filter = {};
  if (mode === 'exam' || mode === 'practice') filter.mode = mode;
  if (grade && [6, 7, 8, 9, 10, 11, 12].includes(Number(grade))) filter.grade = Number(grade);

  const exams = await Exam.find(filter).sort({ created_at: -1 }).lean();
  const examIds = exams.map((e) => e._id);

  const subStats =
    examIds.length > 0
      ? await ExamSubmission.aggregate([
          { $match: { exam_id: { $in: examIds } } },
          {
            $group: {
              _id: '$exam_id',
              submission_count: { $sum: 1 },
              avg_score: { $avg: '$score' },
              max_achieved: { $max: '$score' }
            }
          }
        ])
      : [];

  const statMap = new Map();
  for (const s of subStats) {
    statMap.set(String(s._id), s);
  }

  return exams.map((e) => {
    const id = String(e._id);
    const st = statMap.get(id);
    const maxScore = roundScore(
      (e.questions || []).reduce((sum, q) => sum + (Number(q.points) || 0), 0)
    );
    return {
      ...e,
      id,
      question_count: (e.questions || []).length,
      max_score: maxScore,
      submission_count: st ? st.submission_count : 0,
      avg_score: st ? roundScore(st.avg_score) : null
    };
  });
}

/**
 * Tạo đề thi / đề ôn tập online
 */
async function createExam({
  title,
  description = '',
  purpose = 'Kiểm tra thường xuyên',
  grade = 12,
  mode = 'exam',
  duration_minutes = 45,
  total_points = 10,
  is_open = true,
  shuffle_questions = false,
  shuffle_options = false,
  source_filename = '',
  questions = []
}) {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) {
    throw new BusinessError('Vui lòng nhập tên đề thi / đề ôn tập.', 'INVALID_TITLE');
  }

  const g = normalizeGrade(grade);
  const finalQuestions = normalizeQuestions(questions);
  if (finalQuestions.length === 0) {
    throw new BusinessError('Đề phải có ít nhất 1 câu hỏi.', 'NO_QUESTIONS');
  }

  const isPractice = mode === 'practice';

  const doc = await Exam.create({
    title: cleanTitle,
    description: String(description || '').trim(),
    purpose: String(purpose || 'Kiểm tra thường xuyên').trim(),
    grade: g,
    mode: isPractice ? 'practice' : 'exam',
    exam_type: 'imported',
    total_points: Math.max(1, Number(total_points) || 10),
    duration_minutes: Math.max(0, Number(duration_minutes) || 0),
    share_token: generateExamToken(),
    is_open: Boolean(is_open),
    shuffle_questions: Boolean(shuffle_questions),
    shuffle_options: Boolean(shuffle_options),
    max_attempts: isPractice ? 0 : 1,
    score_display: 'after_submit',
    answer_display: 'after_submit',
    show_result_mode: 'score_and_answers',
    source_filename: String(source_filename || '').trim(),
    questions: finalQuestions
  });

  const obj = doc.toObject();
  return { ...obj, id: String(obj._id) };
}

async function updateExam(
  examId,
  {
    title,
    description,
    purpose,
    grade,
    mode,
    duration_minutes,
    total_points,
    is_open,
    shuffle_questions,
    shuffle_options,
    source_filename,
    questions
  }
) {
  if (!db.isValidId(examId)) {
    throw new BusinessError('Không tìm thấy đề thi.', 'EXAM_NOT_FOUND');
  }
  const existing = await Exam.findById(examId);
  if (!existing) {
    throw new BusinessError('Không tìm thấy đề thi.', 'EXAM_NOT_FOUND');
  }

  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) {
    throw new BusinessError('Vui lòng nhập tên đề thi / đề ôn tập.', 'INVALID_TITLE');
  }

  const normalizedQuestions = normalizeQuestions(questions);
  if (normalizedQuestions.length === 0) {
    throw new BusinessError('Đề phải có ít nhất 1 câu hỏi.', 'NO_QUESTIONS');
  }

  existing.title = cleanTitle;
  existing.description = String(description || '').trim();
  if (purpose !== undefined) existing.purpose = String(purpose || '').trim();
  if (grade !== undefined) existing.grade = normalizeGrade(grade);
  existing.mode = mode === 'practice' ? 'practice' : 'exam';
  existing.duration_minutes = Math.max(0, Number(duration_minutes) || 0);
  if (total_points !== undefined) existing.total_points = Math.max(1, Number(total_points) || 10);
  existing.is_open = Boolean(is_open);
  existing.shuffle_questions = Boolean(shuffle_questions);
  existing.shuffle_options = Boolean(shuffle_options);
  if (source_filename !== undefined) {
    existing.source_filename = String(source_filename || '').trim();
  }
  existing.questions = normalizedQuestions;

  await existing.save();
  const obj = existing.toObject();
  return { ...obj, id: String(obj._id) };
}

async function updateExamOnlineConfig(examId, cfg) {
  if (!db.isValidId(examId)) {
    throw new BusinessError('Không tìm thấy đề thi.', 'EXAM_NOT_FOUND');
  }
  const existing = await Exam.findById(examId);
  if (!existing) {
    throw new BusinessError('Không tìm thấy đề thi.', 'EXAM_NOT_FOUND');
  }

  if (cfg.title && String(cfg.title).trim()) existing.title = String(cfg.title).trim();
  if (cfg.grade !== undefined) existing.grade = normalizeGrade(cfg.grade);
  if (cfg.purpose !== undefined) existing.purpose = String(cfg.purpose || '').trim();
  existing.mode = cfg.mode === 'practice' ? 'practice' : 'exam';
  existing.duration_minutes = Math.max(0, Number(cfg.duration_minutes) || 0);
  existing.open_at = cfg.open_at ? new Date(cfg.open_at) : null;
  existing.close_at = cfg.close_at ? new Date(cfg.close_at) : null;
  existing.access_type = cfg.access_type === 'class' ? 'class' : 'all';
  existing.allowed_class = String(cfg.allowed_class || '').trim();
  existing.exam_password = String(cfg.exam_password || '').trim();
  existing.anti_cheat = Boolean(cfg.anti_cheat);
  existing.shuffle_questions = Boolean(cfg.shuffle_questions);
  existing.shuffle_options = Boolean(cfg.shuffle_options);
  existing.max_attempts =
    existing.mode === 'practice'
      ? Math.max(0, Number(cfg.max_attempts) || 0)
      : Math.max(1, Number(cfg.max_attempts) || 1);

  const scoreDisplay = ['none', 'after_submit', 'after_close'].includes(cfg.score_display)
    ? cfg.score_display
    : 'after_submit';
  const answerDisplay = ['none', 'after_submit', 'after_close'].includes(cfg.answer_display)
    ? cfg.answer_display
    : 'after_submit';
  existing.score_display = scoreDisplay;
  existing.answer_display = answerDisplay;
  existing.show_result_mode = deriveShowResultMode(scoreDisplay, answerDisplay);
  existing.hide_wrong_answers = Boolean(cfg.hide_wrong_answers);
  existing.allow_retry_wrong = Boolean(cfg.allow_retry_wrong);
  existing.hide_leaderboard = Boolean(cfg.hide_leaderboard);
  existing.pre_exam_notice = String(cfg.pre_exam_notice || '').trim();
  if (cfg.is_open !== undefined) existing.is_open = Boolean(cfg.is_open);

  await existing.save();
  const obj = existing.toObject();
  return { ...obj, id: String(obj._id) };
}

async function deleteExam(examId) {
  if (!db.isValidId(examId)) {
    throw new BusinessError('Không tìm thấy đề thi.', 'EXAM_NOT_FOUND');
  }
  await Promise.all([
    ExamSubmission.deleteMany({ exam_id: examId }),
    Exam.deleteOne({ _id: examId })
  ]);
}

async function findExamByPin(pin) {
  const cleanPin = String(pin || '').replace(/\D/g, '').trim();
  if (!cleanPin) return null;
  const doc = await Exam.findOne({ pin: cleanPin }).lean();
  return doc ? { ...doc, id: String(doc._id) } : null;
}

async function findExistingAttemptForExam(examId, studentName, className) {
  const key = normalizeStudentKey(studentName, className);
  if (!key || key === '|') return null;
  const sub = await ExamSubmission.findOne({ exam_id: examId, student_key: key })
    .sort({ submitted_at: -1 })
    .lean();
  return sub ? { ...sub, id: String(sub._id) } : null;
}

async function validateStudentAccess(exam, { studentName, className, examPassword = '' }) {
  if (!exam.is_open) {
    throw new BusinessError('Đề thi này hiện đang đóng, không nhận bài nộp.', 'EXAM_CLOSED');
  }

  const now = new Date();
  if (exam.open_at && now < new Date(exam.open_at)) {
    throw new BusinessError('Chưa đến thời gian mở đề thi.', 'NOT_OPEN_YET');
  }
  if (exam.close_at && now > new Date(exam.close_at)) {
    throw new BusinessError('Đã hết thời hạn làm bài của đề thi này.', 'EXAM_EXPIRED');
  }

  if (exam.exam_password && exam.exam_password.trim() !== String(examPassword || '').trim()) {
    throw new BusinessError('Mật khẩu vào phòng thi không chính xác.', 'INVALID_PASSWORD');
  }

  const cleanName = String(studentName || '').trim();
  const cleanClass = String(className || '').trim();
  if (!cleanName || !cleanClass) {
    throw new BusinessError('Vui lòng nhập đầy đủ Họ tên và Lớp.', 'MISSING_INFO');
  }

  if (
    exam.access_type === 'class' &&
    exam.allowed_class &&
    cleanClass.toLowerCase() !== exam.allowed_class.trim().toLowerCase()
  ) {
    throw new BusinessError(
      `Đề này chỉ dành riêng cho lớp "${exam.allowed_class}".`,
      'CLASS_NOT_ALLOWED'
    );
  }

  const studentKey = normalizeStudentKey(cleanName, cleanClass);
  const maxAllowed =
    exam.mode === 'exam' ? Math.max(1, Number(exam.max_attempts) || 1) : Number(exam.max_attempts) || 0;

  if (maxAllowed > 0) {
    const attemptCount = await ExamSubmission.countDocuments({
      exam_id: exam._id,
      student_key: studentKey
    });
    if (attemptCount >= maxAllowed) {
      const latest = await ExamSubmission.findOne({
        exam_id: exam._id,
        student_key: studentKey
      })
        .sort({ submitted_at: -1 })
        .lean();
      throw new BusinessError(
        `Học sinh "${cleanName}" (${cleanClass}) đã hoàn thành tối đa ${maxAllowed} lượt làm bài cho đề này.`,
        'ALREADY_SUBMITTED',
        { submissionId: latest ? String(latest._id) : null }
      );
    }
  }

  return { cleanName, cleanClass, studentKey };
}

async function submitStudentExam({
  shareToken,
  studentName,
  className,
  examPassword = '',
  answers = {},
  startedAt = null,
  tabSwitches = 0
}) {
  const token = String(shareToken || '').trim();
  const exam = await Exam.findOne({ share_token: token }).lean();
  if (!exam) {
    throw new BusinessError('Đề thi không tồn tại hoặc đường dẫn không hợp lệ.', 'EXAM_NOT_FOUND');
  }

  const { cleanName, cleanClass, studentKey } = await validateStudentAccess(exam, {
    studentName,
    className,
    examPassword
  });

  const graded = gradeExamSubmission(exam, answers);
  const now = new Date();
  const startDt = startedAt ? new Date(startedAt) : null;
  const durationSeconds =
    startDt && !Number.isNaN(startDt.getTime())
      ? Math.max(1, Math.min(24 * 3600, Math.round((now.getTime() - startDt.getTime()) / 1000)))
      : 0;

  const created = await ExamSubmission.create({
    exam_id: exam._id,
    student_name: cleanName,
    class_name: cleanClass,
    student_key: studentKey,
    started_at: startDt && !Number.isNaN(startDt.getTime()) ? startDt : now,
    submitted_at: now,
    duration_seconds: durationSeconds,
    tab_switches: Math.max(0, Number(tabSwitches) || 0),
    score: graded.score,
    max_score: graded.max_score,
    part_scores: graded.part_scores,
    correct_count: graded.correct_count,
    total_questions: graded.total_questions,
    answers: graded.answers
  });

  const obj = created.toObject();
  return { ...obj, id: String(obj._id) };
}

async function getExamResultsOverview(examId) {
  if (!db.isValidId(examId)) return null;
  const examDoc = await Exam.findById(examId).lean();
  if (!examDoc) return null;

  const submissionDocs = await ExamSubmission.find({ exam_id: examId })
    .sort({ score: -1, duration_seconds: 1, submitted_at: -1 })
    .lean();

  const submissions = submissionDocs.map((s) => ({
    ...s,
    id: String(s._id),
    exam_id: String(s.exam_id)
  }));

  const maxScore = roundScore(
    (examDoc.questions || []).reduce((sum, q) => sum + (Number(q.points) || 0), 0)
  );

  const count = submissions.length;
  const avgScore =
    count > 0 ? roundScore(submissions.reduce((s, x) => s + (x.score || 0), 0) / count) : 0;
  const highestScore =
    count > 0 ? roundScore(Math.max(...submissions.map((x) => x.score || 0))) : 0;
  const passThreshold = maxScore > 0 ? maxScore * 0.5 : 5;
  const passCount = submissions.filter((x) => (x.score || 0) >= passThreshold).length;

  const questionStats = (examDoc.questions || []).map((q, idx) => {
    let correct = 0;
    for (const sub of submissions) {
      const a = (sub.answers || []).find((item) => item.question_index === idx);
      if (a && a.is_correct) correct++;
    }
    const accuracy = count > 0 ? Math.round((correct / count) * 100) : 0;
    return {
      index: idx,
      order: q.order || idx + 1,
      type: q.type,
      difficulty: q.difficulty || 'NB',
      content: q.content,
      correct_count: correct,
      total_attempts: count,
      accuracy_pct: accuracy
    };
  });

  return {
    exam: {
      ...examDoc,
      id: String(examDoc._id),
      max_score: maxScore,
      matrix: examDoc.matrix || computeMatrixCounts(examDoc.questions || [])
    },
    submissions,
    summary: {
      count,
      avgScore,
      highestScore,
      maxScore,
      passCount,
      passRate: count > 0 ? Math.round((passCount / count) * 100) : 0
    },
    questionStats
  };
}

function formatDurationMMSS(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}p ${String(rem).padStart(2, '0')}s`;
}

async function exportResultsCsvBuffer(examId) {
  const data = await getExamResultsOverview(examId);
  if (!data) {
    throw new BusinessError('Không tìm thấy đề thi.', 'EXAM_NOT_FOUND');
  }

  const escapeCsv = (val) => {
    const str = String(val ?? '');
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const headers = [
    'STT',
    'Họ và tên',
    'Lớp',
    'Điểm số',
    'Điểm tối đa',
    'Số câu đúng',
    'Tổng số câu',
    'Thời gian làm',
    'Số lần rời tab',
    'Thời điểm nộp'
  ];

  const rows = [headers.map(escapeCsv).join(',')];

  data.submissions.forEach((sub, idx) => {
    const submittedStr = sub.submitted_at
      ? new Date(sub.submitted_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })
      : '';
    rows.push(
      [
        idx + 1,
        sub.student_name,
        sub.class_name,
        sub.score,
        sub.max_score,
        sub.correct_count,
        sub.total_questions,
        formatDurationMMSS(sub.duration_seconds),
        sub.tab_switches || 0,
        submittedStr
      ]
        .map(escapeCsv)
        .join(',')
    );
  });

  return Buffer.from('\uFEFF' + rows.join('\r\n'), 'utf8');
}

module.exports = {
  generateExamToken,
  normalizeStudentKey,
  normalizeQuestions,
  computeMatrixCounts,
  isShortAnswerCorrect,
  gradeExamSubmission,
  sanitizeExamForStudent,
  listExamsWithStats,
  createExam,
  updateExam,
  updateExamOnlineConfig,
  deleteExam,
  findExamByPin,
  findExistingAttemptForExam,
  validateStudentAccess,
  submitStudentExam,
  getExamResultsOverview,
  formatDurationMMSS,
  exportResultsCsvBuffer
};
