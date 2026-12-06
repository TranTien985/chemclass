const bcrypt = require('bcryptjs');
const db = require('../config/db');
const { User } = db.models;
const { hasAnyUser } = require('../middlewares/auth');

async function getSetup(req, res) {
  if (await hasAnyUser()) {
    return res.redirect('/login');
  }
  return res.render('auth/setup', {
    layout: false,
    title: 'Thiết lập tài khoản Gia sư',
    error: null,
    formData: { displayName: 'Lớp Hoá Cô Gia Sư', username: 'admin' }
  });
}

async function postSetup(req, res) {
  if (await hasAnyUser()) {
    return res.redirect('/login');
  }

  const displayName = String(req.body.display_name || '').trim();
  const username = String(req.body.username || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const confirmPassword = String(req.body.confirm_password || '');

  const formData = { displayName, username };

  if (!displayName || !username) {
    return res.status(400).render('auth/setup', {
      layout: false,
      title: 'Thiết lập tài khoản Gia sư',
      error: 'Vui lòng nhập đầy đủ Tên hiển thị và Tên đăng nhập.',
      formData
    });
  }

  if (!/^[a-z0-9_.-]{3,30}$/.test(username)) {
    return res.status(400).render('auth/setup', {
      layout: false,
      title: 'Thiết lập tài khoản Gia sư',
      error: 'Tên đăng nhập dài 3–30 ký tự, chỉ gồm chữ thường không dấu, số, dấu chấm hoặc gạch dưới.',
      formData
    });
  }

  if (password.length < 6) {
    return res.status(400).render('auth/setup', {
      layout: false,
      title: 'Thiết lập tài khoản Gia sư',
      error: 'Mật khẩu phải có ít nhất 6 ký tự.',
      formData
    });
  }

  if (password !== confirmPassword) {
    return res.status(400).render('auth/setup', {
      layout: false,
      title: 'Thiết lập tài khoản Gia sư',
      error: 'Mật khẩu nhập lại không khớp.',
      formData
    });
  }

  const passwordHash = await bcrypt.hash(password, 10);

  const user = await User.create({
    username,
    display_name: displayName,
    password_hash: passwordHash
  });
  await db.setSetting('tutor_name', displayName);

  const userId = String(user._id);

  req.session.regenerate((err) => {
    if (err) return res.redirect('/login');
    req.session.user = { id: userId, username, displayName };
    req.session.flash = {
      type: 'success',
      message: 'Thiết lập tài khoản thành công! Chào mừng bạn đến với hệ thống quản lý lớp Hoá.'
    };
    return res.redirect('/');
  });
}

async function getLogin(req, res) {
  if (!(await hasAnyUser())) {
    return res.redirect('/setup');
  }
  if (req.session?.user) {
    return res.redirect('/');
  }
  return res.render('auth/login', {
    layout: false,
    title: 'Đăng nhập quản lý lớp Hoá',
    error: null,
    username: ''
  });
}

async function postLogin(req, res) {
  if (!(await hasAnyUser())) {
    return res.redirect('/setup');
  }

  const username = String(req.body.username || '').trim().toLowerCase();
  const password = String(req.body.password || '');

  const user = await User.findOne({ username }).lean();

  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).render('auth/login', {
      layout: false,
      title: 'Đăng nhập quản lý lớp Hoá',
      error: 'Tên đăng nhập hoặc mật khẩu không đúng.',
      username
    });
  }

  req.session.regenerate((err) => {
    if (err) {
      return res.status(500).render('auth/login', {
        layout: false,
        title: 'Đăng nhập quản lý lớp Hoá',
        error: 'Có lỗi khởi tạo phiên đăng nhập, vui lòng thử lại.',
        username
      });
    }
    req.session.user = {
      id: String(user._id),
      username: user.username,
      displayName: user.display_name
    };
    return res.redirect('/');
  });
}

function postLogout(req, res) {
  req.session.destroy(() => {
    res.clearCookie('qllh.sid');
    return res.redirect('/login');
  });
}

module.exports = {
  getSetup,
  postSetup,
  getLogin,
  postLogin,
  postLogout
};
