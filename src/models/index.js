const mongoose = require('mongoose');

const { Schema } = mongoose;

const timestampOptions = {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
};

const userSchema = new Schema(
  {
    username: { type: String, required: true, unique: true, trim: true, lowercase: true },
    display_name: { type: String, default: 'Gia sư Hoá' },
    password_hash: { type: String, required: true }
  },
  timestampOptions
);

const appSessionSchema = new Schema({
  sid: { type: String, required: true, unique: true },
  sess: { type: String, required: true },
  expired_at: { type: Date, required: true, index: { expires: 0 } }
});

const settingSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    value: { type: String, default: '' }
  },
  timestampOptions
);

const studentSchema = new Schema(
  {
    full_name: { type: String, required: true, trim: true },
    grade: { type: String, default: '' },
    school: { type: String, default: '' },
    student_phone: { type: String, default: '' },
    parent_name: { type: String, default: '' },
    parent_phone: { type: String, default: '' },
    note: { type: String, default: '' },
    status: { type: String, enum: ['active', 'inactive'], default: 'active', index: true }
  },
  timestampOptions
);

const scheduleItemSchema = new Schema(
  {
    day_of_week: { type: Number, required: true, min: 0, max: 6 },
    start_time: { type: String, required: true },
    end_time: { type: String, required: true }
  },
  { _id: false }
);

const classSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    class_type: { type: String, enum: ['one_on_one', 'group'], default: 'group' },
    grade: { type: String, default: '' },
    fee_per_session: { type: Number, required: true, min: 0 },
    location: { type: String, default: '' },
    note: { type: String, default: '' },
    status: { type: String, enum: ['active', 'paused', 'completed'], default: 'active', index: true },
    start_date: { type: String, default: '' },
    schedules: { type: [scheduleItemSchema], default: [] }
  },
  timestampOptions
);

const enrollmentSchema = new Schema(
  {
    class_id: { type: Schema.Types.ObjectId, ref: 'Class', required: true },
    student_id: { type: Schema.Types.ObjectId, ref: 'Student', required: true },
    joined_date: { type: String, default: '' },
    left_date: { type: String, default: null },
    status: { type: String, enum: ['active', 'left'], default: 'active' }
  },
  timestampOptions
);
enrollmentSchema.index({ class_id: 1, student_id: 1 }, { unique: true });
enrollmentSchema.index({ class_id: 1, status: 1 });
enrollmentSchema.index({ student_id: 1, status: 1 });

const sessionSchema = new Schema(
  {
    class_id: { type: Schema.Types.ObjectId, ref: 'Class', default: null },
    is_trial: { type: Number, enum: [0, 1], default: 0 },
    custom_title: { type: String, default: '', trim: true },
    location: { type: String, default: '', trim: true },
    session_date: { type: String, required: true },
    start_time: { type: String, required: true },
    end_time: { type: String, required: true },
    fee_snapshot: { type: Number, required: true, min: 0 },
    status: { type: String, enum: ['planned', 'completed', 'cancelled'], default: 'planned' },
    is_makeup: { type: Number, enum: [0, 1], default: 0 },
    topic: { type: String, default: '' },
    note: { type: String, default: '' }
  },
  timestampOptions
);
sessionSchema.index({ session_date: 1, start_time: 1 });
sessionSchema.index({ class_id: 1, session_date: 1 });

const attendanceSchema = new Schema(
  {
    session_id: { type: Schema.Types.ObjectId, ref: 'Session', required: true },
    student_id: { type: Schema.Types.ObjectId, ref: 'Student', required: true },
    status: { type: String, enum: ['present', 'absent'], default: 'present' },
    note: { type: String, default: '' }
  },
  timestampOptions
);
attendanceSchema.index({ session_id: 1, student_id: 1 }, { unique: true });
attendanceSchema.index({ student_id: 1, status: 1 });

const invoiceItemSchema = new Schema(
  {
    class_id: { type: Schema.Types.ObjectId, ref: 'Class', default: null },
    class_name_snapshot: { type: String, required: true },
    sessions_count: { type: Number, default: 0 },
    unit_price: { type: Number, default: 0 },
    subtotal: { type: Number, default: 0 },
    attended_dates: { type: [String], default: [] }
  },
  { _id: false }
);

const invoiceSchema = new Schema(
  {
    student_id: { type: Schema.Types.ObjectId, ref: 'Student', required: true },
    month_key: { type: String, required: true },
    share_token: { type: String, required: true, unique: true },
    total_sessions: { type: Number, default: 0 },
    total_amount: { type: Number, default: 0 },
    paid_amount: { type: Number, default: 0 },
    payment_status: { type: String, enum: ['unpaid', 'partial', 'paid'], default: 'unpaid' },
    paid_at: { type: String, default: null },
    payment_method: { type: String, default: '' },
    zalo_sent_at: { type: String, default: null },
    is_locked: { type: Number, enum: [0, 1], default: 0 },
    bank_snapshot: { type: String, default: '' },
    custom_zalo_message: { type: String, default: '' },
    note: { type: String, default: '' },
    items: { type: [invoiceItemSchema], default: [] }
  },
  timestampOptions
);
invoiceSchema.index({ student_id: 1, month_key: 1 }, { unique: true });
invoiceSchema.index({ month_key: 1, payment_status: 1 });

const topicSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    grade: { type: Number, enum: [6, 7, 8, 9, 10, 11, 12], required: true },
    order: { type: Number, default: 0 },
    description: { type: String, default: '' }
  },
  timestampOptions
);
topicSchema.index({ grade: 1, order: 1 });

const examStatementSchema = new Schema(
  {
    text: { type: String, default: '' },
    is_true: { type: Boolean, default: false }
  },
  { _id: false }
);

const questionSchema = new Schema(
  {
    content: { type: String, required: true, trim: true },
    grade: { type: Number, enum: [6, 7, 8, 9, 10, 11, 12], default: 12 },
    topic: { type: Schema.Types.ObjectId, ref: 'Topic', required: true },
    type: {
      type: String,
      enum: ['mcq', 'true_false', 'short_answer'],
      default: 'mcq'
    },
    difficulty: {
      type: String,
      enum: ['NB', 'TH', 'VD', 'VDC'],
      default: 'NB'
    },
    options: { type: [String], default: [] },
    correct_index: { type: Number, default: 0 },
    statements: { type: [examStatementSchema], default: [] },
    correct_answer: { type: String, default: '' },
    explanation: { type: String, default: '' },
    image_url: { type: String, default: '' }
  },
  timestampOptions
);
questionSchema.index({ grade: 1, topic: 1, difficulty: 1, type: 1 });

const examQuestionSchema = new Schema(
  {
    order: { type: Number, default: 1 },
    source_question_id: { type: Schema.Types.ObjectId, ref: 'Question', default: null },
    type: {
      type: String,
      enum: ['mcq', 'true_false', 'short_answer'],
      default: 'mcq'
    },
    difficulty: {
      type: String,
      enum: ['NB', 'TH', 'VD', 'VDC'],
      default: 'NB'
    },
    content: { type: String, required: true },
    options: { type: [String], default: [] },
    correct_index: { type: Number, default: 0 },
    statements: { type: [examStatementSchema], default: [] },
    correct_answer: { type: String, default: '' },
    explanation: { type: String, default: '' },
    points: { type: Number, default: 0.25, min: 0 },
    needs_review: { type: Boolean, default: false }
  },
  { _id: false }
);

const examSchema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    purpose: { type: String, default: 'Kiểm tra thường xuyên' },
    grade: { type: Number, enum: [6, 7, 8, 9, 10, 11, 12], default: 12 },
    mode: { type: String, enum: ['exam', 'practice'], default: 'exam' },
    exam_type: { type: String, enum: ['imported', 'manual', 'matrix'], default: 'imported' },
    total_points: { type: Number, default: 10, min: 1 },
    matrix: {
      NB: { type: Number, default: 0 },
      TH: { type: Number, default: 0 },
      VD: { type: Number, default: 0 },
      VDC: { type: Number, default: 0 }
    },
    pin: { type: String, unique: true, sparse: true },
    exam_password: { type: String, default: '' },
    duration_minutes: { type: Number, default: 45, min: 0 },
    share_token: { type: String, required: true, unique: true },
    is_open: { type: Boolean, default: true },
    open_at: { type: Date, default: null },
    close_at: { type: Date, default: null },
    access_type: { type: String, enum: ['all', 'class'], default: 'all' },
    allowed_class: { type: String, default: '' },
    shuffle_questions: { type: Boolean, default: false },
    shuffle_options: { type: Boolean, default: false },
    anti_cheat: { type: Boolean, default: true },
    max_away_seconds: { type: Number, default: 5, min: 1, max: 300 },
    require_fullscreen: { type: Boolean, default: true },
    desktop_only: { type: Boolean, default: true },
    one_question_at_a_time: { type: Boolean, default: true },
    anti_capture_mode: {
      type: String,
      enum: ['off', 'watermark', 'temporal_noise'],
      default: 'temporal_noise'
    },
    noise_strength: { type: Number, default: 2, min: 1, max: 3 },
    max_attempts: { type: Number, default: 1, min: 0 },
    extra_attempts: {
      type: [
        {
          student_key: { type: String, required: true },
          extra: { type: Number, default: 1, min: 0 }
        }
      ],
      default: []
    },
    score_display: {
      type: String,
      enum: ['none', 'after_submit', 'after_close'],
      default: 'after_submit'
    },
    answer_display: {
      type: String,
      enum: ['none', 'after_submit', 'after_close'],
      default: 'after_submit'
    },
    show_result_mode: {
      type: String,
      enum: ['score_only', 'score_and_answers', 'hidden'],
      default: 'score_and_answers'
    },
    hide_wrong_answers: { type: Boolean, default: false },
    allow_retry_wrong: { type: Boolean, default: true },
    hide_leaderboard: { type: Boolean, default: false },
    pre_exam_notice: { type: String, default: '' },
    source_filename: { type: String, default: '' },
    questions: { type: [examQuestionSchema], default: [] }
  },
  timestampOptions
);
examSchema.index({ created_at: -1 });

const submissionAnswerSchema = new Schema(
  {
    question_index: { type: Number, required: true },
    type: { type: String, enum: ['mcq', 'true_false', 'short_answer'], required: true },
    selected_index: { type: Number, default: null },
    tf_answers: { type: [Schema.Types.Mixed], default: [] },
    text_answer: { type: String, default: '' },
    is_correct: { type: Boolean, default: false },
    earned_points: { type: Number, default: 0 },
    max_points: { type: Number, default: 0 }
  },
  { _id: false }
);

const examSubmissionSchema = new Schema(
  {
    exam_id: { type: Schema.Types.ObjectId, ref: 'Exam', required: true },
    student_name: { type: String, required: true, trim: true },
    class_name: { type: String, required: true, trim: true },
    student_key: { type: String, required: true, index: true },
    started_at: { type: Date, default: null },
    submitted_at: { type: Date, default: Date.now },
    duration_seconds: { type: Number, default: 0 },
    tab_switches: { type: Number, default: 0 },
    away_seconds: { type: Number, default: 0 },
    away_events: {
      type: [
        {
          left_at: { type: Date, default: null },
          returned_at: { type: Date, default: null },
          duration_sec: { type: Number, default: 0 },
          reason: { type: String, default: '' }
        }
      ],
      default: []
    },
    auto_submitted_reason: { type: String, default: '' },
    is_auto_submitted: { type: Boolean, default: false },
    score: { type: Number, default: 0 },
    max_score: { type: Number, default: 0 },
    part_scores: {
      part1: { type: Number, default: 0 },
      part2: { type: Number, default: 0 },
      part3: { type: Number, default: 0 }
    },
    correct_count: { type: Number, default: 0 },
    total_questions: { type: Number, default: 0 },
    answers: { type: [submissionAnswerSchema], default: [] }
  },
  timestampOptions
);
examSubmissionSchema.index({ exam_id: 1, submitted_at: -1 });
examSubmissionSchema.index({ exam_id: 1, student_key: 1 });

const examActiveAttemptSchema = new Schema(
  {
    exam_id: { type: Schema.Types.ObjectId, ref: 'Exam', required: true },
    attempt_token: { type: String, required: true, unique: true },
    student_name: { type: String, required: true, trim: true },
    class_name: { type: String, required: true, trim: true },
    student_key: { type: String, required: true, index: true },
    started_at: { type: Date, default: Date.now },
    last_heartbeat_at: { type: Date, default: Date.now },
    away_seconds: { type: Number, default: 0 },
    tab_switches: { type: Number, default: 0 },
    away_events: {
      type: [
        {
          left_at: { type: Date, default: null },
          returned_at: { type: Date, default: null },
          duration_sec: { type: Number, default: 0 },
          reason: { type: String, default: '' }
        }
      ],
      default: []
    },
    draft_answers: { type: Schema.Types.Mixed, default: {} },
    status: { type: String, enum: ['in_progress', 'submitted'], default: 'in_progress' },
    submission_id: { type: Schema.Types.ObjectId, ref: 'ExamSubmission', default: null }
  },
  timestampOptions
);
examActiveAttemptSchema.index({ exam_id: 1, student_key: 1, status: 1 });

const User = mongoose.models.User || mongoose.model('User', userSchema);
const AppSession = mongoose.models.AppSession || mongoose.model('AppSession', appSessionSchema);
const Setting = mongoose.models.Setting || mongoose.model('Setting', settingSchema);
const Student = mongoose.models.Student || mongoose.model('Student', studentSchema);
const Class = mongoose.models.Class || mongoose.model('Class', classSchema);
const Enrollment = mongoose.models.Enrollment || mongoose.model('Enrollment', enrollmentSchema);
const Session = mongoose.models.Session || mongoose.model('Session', sessionSchema);
const Attendance = mongoose.models.Attendance || mongoose.model('Attendance', attendanceSchema);
const Invoice = mongoose.models.Invoice || mongoose.model('Invoice', invoiceSchema);
const Topic = mongoose.models.Topic || mongoose.model('Topic', topicSchema);
const Question = mongoose.models.Question || mongoose.model('Question', questionSchema);
const Exam = mongoose.models.Exam || mongoose.model('Exam', examSchema);
const ExamSubmission =
  mongoose.models.ExamSubmission || mongoose.model('ExamSubmission', examSubmissionSchema);
const ExamActiveAttempt =
  mongoose.models.ExamActiveAttempt || mongoose.model('ExamActiveAttempt', examActiveAttemptSchema);

module.exports = {
  User,
  AppSession,
  Setting,
  Student,
  Class,
  Enrollment,
  Session,
  Attendance,
  Invoice,
  Topic,
  Question,
  Exam,
  ExamSubmission,
  ExamActiveAttempt
};
