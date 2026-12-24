const DAY_NAMES = [
  'Chủ nhật',
  'Thứ 2',
  'Thứ 3',
  'Thứ 4',
  'Thứ 5',
  'Thứ 6',
  'Thứ 7'
];

/**
 * Định dạng số tiền VNĐ: 150000 -> "150.000đ"
 */
function formatVND(amount) {
  const num = Number(amount) || 0;
  return num.toLocaleString('vi-VN') + 'đ';
}

/**
 * Định dạng ngày YYYY-MM-DD -> DD/MM/YYYY
 */
function formatDate(isoDate) {
  if (!isoDate || typeof isoDate !== 'string') return '';
  const parts = isoDate.slice(0, 10).split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

/**
 * Chuẩn hoá số điện thoại Việt Nam để mở link zalo.me/<sdt>
 */
function normalizePhone(phone) {
  if (!phone) return '';
  let digits = String(phone).replace(/\D+/g, '');
  if (digits.startsWith('84') && digits.length >= 11) {
    digits = '0' + digits.slice(2);
  }
  return digits;
}

const VN_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

const VN_TIME_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Ho_Chi_Minh',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});

/**
 * Lấy ngày hôm nay theo chuẩn giờ Việt Nam (GMT+7) dạng YYYY-MM-DD
 */
function todayISO() {
  return VN_DATE_FMT.format(new Date());
}

/**
 * Lấy giờ:phút hiện tại theo chuẩn giờ Việt Nam (GMT+7) dạng HH:MM
 */
function currentTimeHHMM() {
  return VN_TIME_FMT.format(new Date()).slice(0, 5);
}

/**
 * Lấy tháng hiện tại dạng YYYY-MM
 */
function currentMonthKey() {
  return todayISO().slice(0, 7);
}

module.exports = {
  DAY_NAMES,
  formatVND,
  formatDate,
  normalizePhone,
  todayISO,
  currentTimeHHMM,
  currentMonthKey
};
