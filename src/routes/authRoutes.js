const express = require('express');
const rateLimit = require('express-rate-limit');
const asyncHandler = require('../utils/asyncHandler');
const authController = require('../controllers/authController');

const router = express.Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).render('auth/login', {
      layout: false,
      title: 'Đăng nhập quản lý lớp Hoá',
      error: 'Bạn đã nhập sai quá nhiều lần. Vui lòng đợi 15 phút rồi thử lại.',
      username: req.body?.username || ''
    });
  }
});

router.get('/setup', asyncHandler(authController.getSetup));
router.post('/setup', asyncHandler(authController.postSetup));

router.get('/login', asyncHandler(authController.getLogin));
router.post('/login', loginLimiter, asyncHandler(authController.postLogin));

router.post('/logout', authController.postLogout);

module.exports = router;
