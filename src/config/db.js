const dns = require('node:dns');
const mongoose = require('mongoose');
const models = require('../models');

const DEFAULT_ZALO_TEMPLATE = [
  '{loi_chao}',
  'Cô gửi gia đình phiếu tổng kết học phí môn Hoá tháng {thang}:',
  '{chi_tiet_lop}',
  '👉 {dong_tong_tien}',
  '📄 Xem phiếu chi tiết tại: {link_phieu}',
  '{ngan_hang}',
  '{loi_nhan}'
].join('\n');

const DEFAULT_SETTINGS = {
  tutor_name: 'Lớp Hoá Cô Gia Sư',
  tutor_phone: '',
  bank_name: '',
  bank_account_no: '',
  bank_account_name: '',
  invoice_footer_note: 'Quý phụ huynh vui lòng kiểm tra buổi học và chuyển khoản học phí giúp cô nhé. Xin cảm ơn!',
  zalo_message_template: DEFAULT_ZALO_TEMPLATE
};

function isValidId(val) {
  if (val === null || val === undefined) return false;
  const str = String(val).trim();
  if (!/^[a-fA-F0-9]{24}$/.test(str)) return false;
  return mongoose.Types.ObjectId.isValid(str);
}

function toId(val) {
  if (!val) return '';
  if (typeof val === 'object' && val._id) return String(val._id);
  return String(val);
}

function nowLocalISO() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(new Date());

  const get = (type) => parts.find((p) => p.type === type)?.value || '00';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
}

async function initDefaultSettings() {
  const ops = Object.entries(DEFAULT_SETTINGS).map(([key, value]) => ({
    updateOne: {
      filter: { key },
      update: { $setOnInsert: { key, value } },
      upsert: true
    }
  }));

  if (ops.length > 0) {
    await models.Setting.bulkWrite(ops, { ordered: false });
    invalidateSettingsCache();
  }
}

async function connectDB(uriOverride) {
  const uri = String(uriOverride || process.env.MONGODB_URI || '').trim();
  if (!uri) {
    throw new Error(
      'Thiếu biến môi trường MONGODB_URI. Vui lòng cấu hình chuỗi kết nối MongoDB Atlas trong file .env hoặc trên Render.'
    );
  }

  if (mongoose.connection.readyState === 1) {
    await initDefaultSettings();
    return mongoose.connection;
  }

  // Trên một số mạng Wi-Fi/router ở Việt Nam, DNS mặc định chặn truy vấn SRV của mongodb+srv://
  if (uri.startsWith('mongodb+srv://')) {
    try {
      dns.setServers(['8.8.8.8', '1.1.1.1']);
    } catch (_) {
      // Bỏ qua nếu môi trường không cho đổi DNS resolver
    }
  }

  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 15000
  });

  await Promise.all(Object.values(models).map((m) => m.init()));
  await initDefaultSettings();
  return mongoose.connection;
}

let settingsCache = null;
let settingsCacheExpiresAt = 0;
const SETTINGS_CACHE_TTL_MS = 60 * 1000;

function invalidateSettingsCache() {
  settingsCache = null;
  settingsCacheExpiresAt = 0;
}

async function disconnectDB() {
  invalidateSettingsCache();
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

async function getSettingsMap() {
  const now = Date.now();
  if (settingsCache && now < settingsCacheExpiresAt) {
    return { ...settingsCache };
  }
  const rows = await models.Setting.find({}).lean();
  const map = { ...DEFAULT_SETTINGS };
  for (const r of rows) {
    map[r.key] = r.value;
  }
  settingsCache = map;
  settingsCacheExpiresAt = now + SETTINGS_CACHE_TTL_MS;
  return { ...map };
}

async function setSetting(key, value) {
  await models.Setting.findOneAndUpdate(
    { key },
    { $set: { value: String(value ?? '') } },
    { upsert: true, returnDocument: 'after' }
  );
  invalidateSettingsCache();
}

module.exports = {
  mongoose,
  models,
  DEFAULT_ZALO_TEMPLATE,
  DEFAULT_SETTINGS,
  isValidId,
  toId,
  nowLocalISO,
  initDefaultSettings,
  connectDB,
  disconnectDB,
  getSettingsMap,
  setSetting,
  invalidateSettingsCache
};
