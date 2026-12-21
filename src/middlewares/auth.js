const db = require('../config/db');
const { User } = db.models;
const { formatVND, formatDate, DAY_NAMES, todayISO, currentMonthKey } = require('../utils/format');

async function hasAnyUser() {
  const doc = await User.exists({});
  return Boolean(doc);
}

/**
 * Gắn flash message, helper định dạng và thông tin chung vào res.locals
 */
async function localsMiddleware(req, res, next) {
  try {
    req.flash = function setFlash(type, message) {
      if (req.session) {
        req.session.flash = { type, message };
      }
    };

    res.locals.flash = req.session?.flash || null;
    if (req.session?.flash) {
      delete req.session.flash;
    }

    res.locals.currentUser = req.session?.user || null;
    const skipSettings =
      (req.headers.accept && req.headers.accept.includes('application/json') && req.method !== 'GET') ||
      req.path.endsWith('/qr') ||
      req.path.endsWith('.ics');
    res.locals.appSettings = skipSettings ? db.DEFAULT_SETTINGS : await db.getSettingsMap();
    res.locals.currentPath = req.path;
    res.locals.formatVND = formatVND;
    res.locals.formatDate = formatDate;
    res.locals.DAY_NAMES = DAY_NAMES;
    res.locals.todayISO = todayISO;
    res.locals.currentMonthKey = currentMonthKey;
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Bắt buộc đăng nhập. Nếu chưa có tài khoản nào trong DB thì dẫn tới /setup.
 */
async function requireAuth(req, res, next) {
  try {
    if (req.session?.user) {
      return next();
    }
    if (!(await hasAnyUser())) {
      return res.redirect('/setup');
    }
    return res.redirect('/login');
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  hasAnyUser,
  localsMiddleware,
  requireAuth
};
