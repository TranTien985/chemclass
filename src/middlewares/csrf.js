const crypto = require('node:crypto');

function csrfMiddleware(req, res, next) {
  if (!req.session) return next();

  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(24).toString('hex');
  }

  res.locals.csrfToken = req.session.csrfToken;

  const safeMethods = ['GET', 'HEAD', 'OPTIONS'];
  if (safeMethods.includes(req.method)) {
    return next();
  }

  const submitted =
    (req.body && req.body._csrf) ||
    req.headers['x-csrf-token'];

  if (!submitted || submitted !== req.session.csrfToken) {
    if (req.headers.accept && req.headers.accept.includes('application/json')) {
      return res.status(403).json({
        ok: false,
        code: 'INVALID_CSRF',
        message: 'Phiên làm việc đã thay đổi hoặc hết hạn. Vui lòng tải lại trang.'
      });
    }
    res.status(403);
    return res.render('errors/error', {
      layout: false,
      statusCode: 403,
      title: 'Phiên biểu mẫu không hợp lệ',
      message: 'Phiên làm việc đã thay đổi hoặc hết hạn. Vui lòng quay lại và tải lại trang.'
    });
  }

  return next();
}

module.exports = csrfMiddleware;
