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
    class_id: { type: Schema.Types.ObjectId, ref: 'Class', required: true },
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
    class_id: { type: Schema.Types.ObjectId, ref: 'Class', required: true },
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

const User = mongoose.models.User || mongoose.model('User', userSchema);
const AppSession = mongoose.models.AppSession || mongoose.model('AppSession', appSessionSchema);
const Setting = mongoose.models.Setting || mongoose.model('Setting', settingSchema);
const Student = mongoose.models.Student || mongoose.model('Student', studentSchema);
const Class = mongoose.models.Class || mongoose.model('Class', classSchema);
const Enrollment = mongoose.models.Enrollment || mongoose.model('Enrollment', enrollmentSchema);
const Session = mongoose.models.Session || mongoose.model('Session', sessionSchema);
const Attendance = mongoose.models.Attendance || mongoose.model('Attendance', attendanceSchema);
const Invoice = mongoose.models.Invoice || mongoose.model('Invoice', invoiceSchema);

module.exports = {
  User,
  AppSession,
  Setting,
  Student,
  Class,
  Enrollment,
  Session,
  Attendance,
  Invoice
};
