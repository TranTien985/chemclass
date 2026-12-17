const crypto = require('node:crypto');
const db = require('../config/db');
const { Setting } = db.models;
const { todayISO } = require('../utils/format');
const scheduleService = require('./scheduleService');

async function getOrCreateCalendarToken() {
  const row = await Setting.findOne({ key: 'calendar_feed_token' }).lean();
  if (row && row.value && /^[a-f0-9]{24,64}$/.test(row.value)) {
    return row.value;
  }
  const token = crypto.randomBytes(16).toString('hex');
  await db.setSetting('calendar_feed_token', token);
  return token;
}

async function rotateCalendarToken() {
  const token = crypto.randomBytes(16).toString('hex');
  await db.setSetting('calendar_feed_token', token);
  return token;
}

async function isValidCalendarToken(token) {
  if (!token || !/^[a-f0-9]{24,64}$/.test(String(token))) return false;
  const row = await Setting.findOne({ key: 'calendar_feed_token' }).lean();
  return Boolean(row && row.value === token);
}

function formatIcsLocalDateTime(isoDate, hhmm) {
  const d = String(isoDate || '').replace(/-/g, '');
  const t = String(hhmm || '00:00').replace(/:/g, '');
  return `${d}T${t}00`;
}

function escapeIcsText(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/**
 * Tạo đường dẫn 1 chạm mở thẳng Google Calendar với thông tin buổi dạy đã điền sẵn
 */
function buildGoogleCalendarEventUrl(session) {
  const startDt = formatIcsLocalDateTime(session.session_date, session.start_time);
  const endDt = formatIcsLocalDateTime(session.session_date, session.end_time);

  const typeLabel =
    session.class_type === 'trial'
      ? 'Lớp ngoài / Học thử'
      : session.class_type === 'one_on_one'
        ? 'Kèm 1-1'
        : 'Lớp nhóm';
  const prefix = session.class_type === 'trial' ? '[Học thử] ' : session.is_makeup ? '[Dạy bù] ' : '';
  const summary = `${prefix}${session.class_name}`;
  const detailsParts = [`Hình thức: ${typeLabel}`];
  if (session.topic) detailsParts.push(`Nội dung bài dạy: ${session.topic}`);
  if (session.note) detailsParts.push(`Ghi chú: ${session.note}`);

  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: summary,
    dates: `${startDt}/${endDt}`,
    ctz: 'Asia/Ho_Chi_Minh',
    location: session.location || '',
    details: detailsParts.join('\n')
  });

  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/**
 * Tạo nội dung chuẩn iCalendar (.ics) theo RFC 5545 để nhập hoặc đăng ký tự động trên Google Calendar
 */
async function buildIcsFeed({ classId = null } = {}) {
  const today = todayISO();
  const fromDate = scheduleService.addDaysISO(today, -30);
  const toDate = scheduleService.addDaysISO(today, 90);

  await scheduleService.autoEnsureSessionsForRange({ fromDate: today, toDate, classId });

  const [sessions, settings] = await Promise.all([
    scheduleService.getSessionsInRange({
      fromDate,
      toDate,
      classId,
      includeCancelled: false
    }),
    db.getSettingsMap()
  ]);

  const calName = settings.tutor_name
    ? `Lịch dạy — ${settings.tutor_name}`
    : 'Lịch dạy Gia sư Hoá';

  const nowStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//QuanLyLopHoc//GiaSuHoa//VI',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
    'X-WR-TIMEZONE:Asia/Ho_Chi_Minh'
  ];

  for (const s of sessions) {
    const dtStart = formatIcsLocalDateTime(s.session_date, s.start_time);
    const dtEnd = formatIcsLocalDateTime(s.session_date, s.end_time);
    const prefix = s.class_type === 'trial' ? '[Học thử] ' : s.is_makeup ? '[Dạy bù] ' : '';
    const title = `${prefix}${s.class_name}`;

    const descLines = [
      `Hình thức: ${s.class_type === 'trial' ? 'Lớp ngoài / Học thử' : s.class_type === 'one_on_one' ? 'Kèm 1-1' : 'Lớp nhóm'}`
    ];
    if (s.topic) descLines.push(`Nội dung: ${s.topic}`);
    if (s.note) descLines.push(`Ghi chú: ${s.note}`);

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:session-${s.id}@quanlylophoc.local`);
    lines.push(`DTSTAMP:${nowStamp}`);
    lines.push(`DTSTART;TZID=Asia/Ho_Chi_Minh:${dtStart}`);
    lines.push(`DTEND;TZID=Asia/Ho_Chi_Minh:${dtEnd}`);
    lines.push(`SUMMARY:${escapeIcsText(title)}`);
    if (s.location) {
      lines.push(`LOCATION:${escapeIcsText(s.location)}`);
    }
    lines.push(`DESCRIPTION:${escapeIcsText(descLines.join('\n'))}`);
    lines.push('BEGIN:VALARM');
    lines.push('TRIGGER:-PT30M');
    lines.push('ACTION:DISPLAY');
    lines.push(`DESCRIPTION:Sắp đến giờ dạy ${escapeIcsText(s.class_name)}`);
    lines.push('END:VALARM');
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

module.exports = {
  getOrCreateCalendarToken,
  rotateCalendarToken,
  isValidCalendarToken,
  buildGoogleCalendarEventUrl,
  buildIcsFeed
};
