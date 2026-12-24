const path = require('node:path');
const express = require('express');
const session = require('express-session');
const expressLayouts = require('express-ejs-layouts');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const { mongoose } = require('./config/db');
const MongoSessionStore = require('./config/sessionStore');
const asyncHandler = require('./utils/asyncHandler');
const csrfMiddleware = require('./middlewares/csrf');
const { localsMiddleware } = require('./middlewares/auth');
const authRoutes = require('./routes/authRoutes');
const indexRoutes = require('./routes/indexRoutes');
const tuitionController = require('./controllers/tuitionController');
const scheduleController = require('./controllers/scheduleController');
const examController = require('./controllers/examController');

const app = express();

if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://cdn.jsdelivr.net', 'https://fonts.gstatic.com'],
        scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net'],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        connectSrc: ["'self'", 'https://img.vietqr.io', 'https://cdn.jsdelivr.net']
      }
    }
  })
);

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(expressLayouts);
app.set('layout', 'layouts/main');

// Kiểm tra trạng thái sống của server và kết nối MongoDB (chạy trước session để phản hồi <1ms, không tốn truy vấn DB)
app.get('/health', (_req, res) => {
  const dbConnected = mongoose.connection.readyState === 1;
  if (!dbConnected) {
    return res.status(503).json({ status: 'db_disconnected' });
  }
  return res.json({ status: 'ok' });
});

app.use(express.static(path.join(process.cwd(), 'public'), { maxAge: '7d' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));
app.use(express.json({ limit: '5mb' }));

app.use(
  session({
    name: 'qllh.sid',
    store: new MongoSessionStore(),
    secret: process.env.SESSION_SECRET || 'dev_fallback_secret_change_me',
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 14 * 24 * 60 * 60 * 1000
    }
  })
);

app.use(localsMiddleware);
app.use(csrfMiddleware);

// Route phiếu học phí chỉ xem công khai cho phụ huynh (không cần đăng nhập)
app.get('/p/:token', asyncHandler(tuitionController.getPublicReceipt));
app.get('/p/:token/qr', asyncHandler(tuitionController.getPublicReceiptQr));

// Route đăng ký lịch dạy tự động (.ics) cho Google Calendar (bảo mật bằng token bí mật)
app.get('/calendar/:token.ics', asyncHandler(scheduleController.getPublicIcsFeed));

// Route làm bài thi / ôn tập công khai cho học sinh (không cần đăng nhập)
const publicExamLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false
});
const publicHeartbeatLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 400,
  standardHeaders: true,
  legacyHeaders: false
});
app.get('/t/:token', asyncHandler(examController.getPublicExamPage));
app.post('/t/:token/check', publicExamLimiter, asyncHandler(examController.postCheckAttempt));
app.post('/t/:token/heartbeat', publicHeartbeatLimiter, asyncHandler(examController.postExamHeartbeat));
app.post('/t/:token/submit', publicExamLimiter, asyncHandler(examController.postSubmitPublicExam));
app.get('/t/:token/result/:submissionId', asyncHandler(examController.getPublicResultPage));

app.use('/', authRoutes);
app.use('/', indexRoutes);

// 404 handler
app.use((req, res) => {
  res.status(404).render('errors/error', {
    layout: false,
    statusCode: 404,
    title: 'Không tìm thấy trang',
    message: 'Đường dẫn bạn truy cập không tồn tại.'
  });
});

// Error handler
app.use((err, req, res, _next) => {
  console.error('[App Error]:', err);
  res.status(500).render('errors/error', {
    layout: false,
    statusCode: 500,
    title: 'Lỗi hệ thống',
    message:
      process.env.NODE_ENV === 'production'
        ? 'Đã xảy ra lỗi ngoài ý muốn, vui lòng thử lại.'
        : err.message
  });
});

module.exports = app;
