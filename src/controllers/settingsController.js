const bcrypt = require('bcryptjs');
const db = require('../config/db');
const { User, Setting, Student, Class, Enrollment, Session, Attendance, Invoice } = db.models;
const { todayISO } = require('../utils/format');

async function getSettings(req, res) {
  return res.render('settings/index', {
    title: 'Cài đặt hệ thống',
    settings: await db.getSettingsMap(),
    defaultZaloTemplate: db.DEFAULT_ZALO_TEMPLATE
  });
}

async function postProfileSettings(req, res) {
  const resetTemplate = req.body.reset_zalo_template === '1';
  const rawTemplate = String(req.body.zalo_message_template || '').trim();

  const fields = {
    tutor_name: String(req.body.tutor_name || '').trim() || 'Lớp Hoá Cô Gia Sư',
    tutor_phone: String(req.body.tutor_phone || '').trim(),
    bank_name: String(req.body.bank_name || '').trim(),
    bank_account_no: String(req.body.bank_account_no || '').trim(),
    bank_account_name: String(req.body.bank_account_name || '').trim().toUpperCase(),
    invoice_footer_note: String(req.body.invoice_footer_note || '').trim(),
    zalo_message_template: resetTemplate
      ? db.DEFAULT_ZALO_TEMPLATE
      : rawTemplate || db.DEFAULT_ZALO_TEMPLATE
  };

  await Setting.bulkWrite(
    Object.entries(fields).map(([key, value]) => ({
      updateOne: {
        filter: { key },
        update: { $set: { value } },
        upsert: true
      }
    }))
  );
  db.invalidateSettingsCache();

  if (req.session?.user?.id && db.isValidId(req.session.user.id)) {
    await User.updateOne(
      { _id: req.session.user.id },
      { $set: { display_name: fields.tutor_name } }
    );
    req.session.user.displayName = fields.tutor_name;
  }

  req.flash('success', 'Đã lưu thông tin lớp học và tài khoản ngân hàng.');
  return res.redirect('/settings');
}

async function postChangePassword(req, res) {
  const currentPassword = String(req.body.current_password || '');
  const newPassword = String(req.body.new_password || '');
  const confirmPassword = String(req.body.confirm_password || '');

  if (newPassword.length < 6) {
    req.flash('error', 'Mật khẩu mới phải có ít nhất 6 ký tự.');
    return res.redirect('/settings');
  }

  if (newPassword !== confirmPassword) {
    req.flash('error', 'Mật khẩu mới nhập lại không khớp.');
    return res.redirect('/settings');
  }

  const user =
    req.session?.user?.id && db.isValidId(req.session.user.id)
      ? await User.findById(req.session.user.id)
      : null;

  if (!user || !(await bcrypt.compare(currentPassword, user.password_hash))) {
    req.flash('error', 'Mật khẩu hiện tại không đúng.');
    return res.redirect('/settings');
  }

  user.password_hash = await bcrypt.hash(newPassword, 10);
  await user.save();

  req.flash('success', 'Đã đổi mật khẩu đăng nhập thành công.');
  return res.redirect('/settings');
}

async function downloadBackup(req, res) {
  const fileName = `backup-lop-hoa-${todayISO()}.json`;

  try {
    const [settings, students, classes, enrollments, sessions, attendances, invoices] =
      await Promise.all([
        Setting.find({ key: { $ne: 'gemini_api_key' } }).select('-_id -__v').lean(),
        Student.find({}).select('-__v').lean(),
        Class.find({}).select('-__v').lean(),
        Enrollment.find({}).select('-__v').lean(),
        Session.find({}).select('-__v').lean(),
        Attendance.find({}).select('-__v').lean(),
        Invoice.find({}).select('-__v').lean()
      ]);

    const payload = {
      exported_at: db.nowLocalISO(),
      app: 'quan-ly-lop-hoc-hoa',
      version: 1,
      settings,
      students,
      classes,
      enrollments,
      sessions,
      attendances,
      invoices
    };

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return res.send(JSON.stringify(payload, null, 2));
  } catch (err) {
    req.flash('error', 'Không thể tạo bản sao lưu dữ liệu: ' + err.message);
    return res.redirect('/settings');
  }
}

module.exports = {
  getSettings,
  postProfileSettings,
  postChangePassword,
  downloadBackup
};
