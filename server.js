require('dotenv').config();
const app = require('./src/app');
const { connectDB, disconnectDB } = require('./src/config/db');

const PORT = Number(process.env.PORT) || 3000;

async function start() {
  try {
    await connectDB();
    console.log('✓ Đã kết nối MongoDB thành công.');

    const server = app.listen(PORT, '0.0.0.0', () => {
      console.log('=================================================');
      console.log('  Hệ thống Quản lý Lớp Hoá đang chạy tại:');
      console.log(`  http://localhost:${PORT}`);
      console.log('=================================================');
    });

    const shutdown = async (signal) => {
      console.log(`\nĐang tắt server (${signal})...`);
      server.close(async () => {
        await disconnectDB();
        process.exit(0);
      });
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  } catch (err) {
    console.error('✗ Không thể khởi động ứng dụng:', err.message);
    process.exit(1);
  }
}

start();
