const crypto = require('node:crypto');
const db = require('../config/db');
const { Session, Attendance, Invoice } = db.models;
const { formatVND, formatDate, normalizePhone } = require('../utils/format');
const {
  BusinessError,
  getMonthRange,
  buildOverduePlannedQuery,
  cleanupCancelledSessionAttendances
} = require('./scheduleService');

function generateShareToken() {
  return crypto.randomBytes(16).toString('hex');
}

function formatShortDayMonth(isoDate) {
  if (!isoDate || typeof isoDate !== 'string') return '';
  const parts = isoDate.slice(0, 10).split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}`;
}

function formatMonthDisplay(monthKey) {
  if (!monthKey || !/^\d{4}-\d{2}$/.test(monthKey)) return monthKey || '';
  const [y, m] = monthKey.split('-');
  return `${m}/${y}`;
}

function computePaymentStatus(totalAmount, paidAmount) {
  const total = Number(totalAmount) || 0;
  const paid = Number(paidAmount) || 0;
  if (total > 0 && paid >= total) return 'paid';
  if (paid > 0 && paid < total) return 'partial';
  return 'unpaid';
}

function buildBankSnapshotJson(settingsMap) {
  const s = settingsMap || {};
  return JSON.stringify({
    tutor_name: s.tutor_name || 'Lớp Hoá Cô Gia Sư',
    tutor_phone: s.tutor_phone || '',
    bank_name: s.bank_name || '',
    bank_account_no: s.bank_account_no || '',
    bank_account_name: s.bank_account_name || '',
    invoice_footer_note: s.invoice_footer_note || ''
  });
}

/**
 * Kết hợp thông tin ngân hàng đã lưu trong hoá đơn với cài đặt mới nhất
 * (Nếu lúc chốt tháng gia sư chưa điền STK mà điền bổ sung sau ở Cài đặt, phiếu vẫn hiển thị đầy đủ)
 */
async function resolveReceiptSettings(bankSnapshotStr, liveSettingsMap = null) {
  const live = liveSettingsMap || (await db.getSettingsMap());
  let snap = {};
  if (bankSnapshotStr) {
    try {
      snap = JSON.parse(bankSnapshotStr);
    } catch (_) {
      snap = {};
    }
  }
  return {
    tutor_name: snap.tutor_name || live.tutor_name || 'Lớp Hoá Cô Gia Sư',
    tutor_phone: snap.tutor_phone || live.tutor_phone || '',
    bank_name: snap.bank_name || live.bank_name || '',
    bank_account_no: snap.bank_account_no || live.bank_account_no || '',
    bank_account_name: snap.bank_account_name || live.bank_account_name || '',
    invoice_footer_note: snap.invoice_footer_note || live.invoice_footer_note || ''
  };
}

/**
 * Tổng kết học phí cho toàn bộ học sinh có buổi đi học (Có mặt) trong tháng `monthKey` (YYYY-MM)
 * Quy tắc cốt lõi:
 * 1. Chỉ tính buổi học có `sessions.status = 'completed'` VÀ `attendances.status = 'present'`.
 *    Học sinh vắng ('absent') hoặc buổi đã huỷ ('cancelled') hoặc chưa dạy ('planned') = 0đ.
 * 2. Gom nhóm chi tiết theo `(student_id, class_id, fee_snapshot)` để nếu lớp đổi giá giữa tháng,
 *    từng giai đoạn giá đều hiển thị minh bạch số buổi × đơn giá đúng thời điểm đó.
 * 3. Không ghi đè các phiếu đã khoá sổ (`is_locked = 1`).
 * 4. Với phiếu chưa khoá đã tồn tại: giữ nguyên `share_token`, `paid_amount`, `zalo_sent_at`, `note`.
 */
async function summarizeMonth(monthKey) {
  const { startDate, endDate } = getMonthRange(monthKey);

  // Tự động xoá sạch mọi điểm danh còn sót của các buổi đã bấm Nghỉ (cancelled)
  await cleanupCancelledSessionAttendances();

  const completedSessions = await Session.find({
    session_date: { $gte: startDate, $lte: endDate },
    status: 'completed'
  })
    .populate('class_id', 'name')
    .sort({ session_date: 1, start_time: 1 })
    .lean();

  const sessionMap = new Map();
  for (const s of completedSessions) {
    sessionMap.set(String(s._id), s);
  }

  const sessionIds = completedSessions.map((s) => s._id);
  const presentAttendances =
    sessionIds.length > 0
      ? await Attendance.find({
          session_id: { $in: sessionIds },
          status: 'present'
        }).lean()
      : [];

  // Sắp xếp để thứ tự lớp và ngày học trong items luôn nhất quán
  const attendedEntries = [];
  for (const att of presentAttendances) {
    const sess = sessionMap.get(String(att.session_id));
    if (!sess || !sess.class_id) continue;
    attendedEntries.push({
      student_id: String(att.student_id),
      class_id: String(sess.class_id._id || sess.class_id),
      class_name: sess.class_id.name || '',
      session_date: sess.session_date,
      start_time: sess.start_time,
      fee_snapshot: Number(sess.fee_snapshot) || 0
    });
  }

  attendedEntries.sort((a, b) => {
    if (a.student_id !== b.student_id) return a.student_id.localeCompare(b.student_id);
    const nameCmp = a.class_name.localeCompare(b.class_name, 'vi');
    if (nameCmp !== 0) return nameCmp;
    if (a.session_date !== b.session_date) return a.session_date.localeCompare(b.session_date);
    return a.start_time.localeCompare(b.start_time);
  });

  // Gom nhóm theo student_id -> Map(`${class_id}_${fee_snapshot}`)
  const byStudent = new Map();
  for (const row of attendedEntries) {
    if (!byStudent.has(row.student_id)) {
      byStudent.set(row.student_id, new Map());
    }
    const itemMap = byStudent.get(row.student_id);
    const key = `${row.class_id}_${row.fee_snapshot}`;
    if (!itemMap.has(key)) {
      itemMap.set(key, {
        classId: row.class_id,
        className: row.class_name,
        unitPrice: row.fee_snapshot,
        dates: []
      });
    }
    itemMap.get(key).dates.push(row.session_date);
  }

  const [existingInvoices, settingsMap] = await Promise.all([
    Invoice.find({ month_key: monthKey }).lean(),
    db.getSettingsMap()
  ]);

  const existingMap = new Map();
  for (const inv of existingInvoices) {
    existingMap.set(String(inv.student_id), inv);
  }

  const bankSnapshot = buildBankSnapshotJson(settingsMap);
  let createdCount = 0;
  let updatedCount = 0;
  let removedZeroCount = 0;
  let skippedLockedCount = 0;

  const processedStudentIds = new Set();
  const bulkOps = [];

  for (const [studentId, itemMap] of byStudent.entries()) {
    processedStudentIds.add(studentId);
    const existing = existingMap.get(studentId);

    if (existing && existing.is_locked === 1) {
      skippedLockedCount++;
      continue;
    }

    const items = [];
    let totalSessions = 0;
    let totalAmount = 0;

    for (const item of itemMap.values()) {
      const count = item.dates.length;
      const subtotal = count * item.unitPrice;
      totalSessions += count;
      totalAmount += subtotal;
      items.push({
        class_id: item.classId,
        class_name_snapshot: item.className,
        sessions_count: count,
        unit_price: item.unitPrice,
        subtotal,
        attended_dates: item.dates
      });
    }

    if (!existing) {
      bulkOps.push({
        insertOne: {
          document: {
            student_id: studentId,
            month_key: monthKey,
            share_token: generateShareToken(),
            total_sessions: totalSessions,
            total_amount: totalAmount,
            paid_amount: 0,
            payment_status: 'unpaid',
            is_locked: 0,
            bank_snapshot: bankSnapshot,
            items
          }
        }
      });
      createdCount++;
    } else {
      const nextStatus = computePaymentStatus(totalAmount, existing.paid_amount);
      const keepCustomMsg =
        existing.total_sessions === totalSessions && existing.total_amount === totalAmount
          ? existing.custom_zalo_message || ''
          : '';

      bulkOps.push({
        updateOne: {
          filter: { _id: existing._id },
          update: {
            $set: {
              total_sessions: totalSessions,
              total_amount: totalAmount,
              payment_status: nextStatus,
              bank_snapshot: bankSnapshot,
              custom_zalo_message: keepCustomMsg,
              items
            }
          }
        }
      });
      updatedCount++;
    }
  }

  // Xử lý những hoá đơn cũ trong tháng mà sau khi sửa điểm danh học sinh không còn buổi Có mặt nào
  for (const existing of existingInvoices) {
    const sid = String(existing.student_id);
    if (processedStudentIds.has(sid)) continue;
    if (existing.is_locked === 1) {
      skippedLockedCount++;
      continue;
    }
    if ((existing.paid_amount || 0) === 0) {
      bulkOps.push({
        deleteOne: { filter: { _id: existing._id } }
      });
      removedZeroCount++;
    } else {
      bulkOps.push({
        updateOne: {
          filter: { _id: existing._id },
          update: {
            $set: {
              total_sessions: 0,
              total_amount: 0,
              payment_status: 'paid',
              items: []
            }
          }
        }
      });
      updatedCount++;
    }
  }

  if (bulkOps.length > 0) {
    await Invoice.bulkWrite(bulkOps);
  }

  const [plannedSessionsCount, overduePlannedSessionsCount] = await Promise.all([
    Session.countDocuments({
      session_date: { $gte: startDate, $lte: endDate },
      status: 'planned'
    }),
    Session.countDocuments(
      buildOverduePlannedQuery({ fromDate: startDate, toDate: endDate })
    )
  ]);

  return {
    monthKey,
    createdCount,
    updatedCount,
    removedZeroCount,
    skippedLockedCount,
    plannedSessionsCount,
    overduePlannedSessionsCount
  };
}

/**
 * Tạo đường dẫn mã VietQR tự động điền sẵn số tiền & nội dung chuyển khoản cho từng học sinh
 */
function buildVietQrInfo({ invoice, settings }) {
  const rawBank = String(settings?.bank_name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/\s+/g, '');

  const bankCodeMap = {
    vietcombank: 'VCB', vcb: 'VCB',
    mbbank: 'MB', mb: 'MB', quandoi: 'MB',
    techcombank: 'TCB', tcb: 'TCB',
    vietinbank: 'ICB', icb: 'ICB', ctg: 'ICB',
    bidv: 'BIDV',
    acb: 'ACB',
    vpbank: 'VPB', vpb: 'VPB',
    tpbank: 'TPB', tpb: 'TPB',
    agribank: 'VBA', vba: 'VBA',
    sacombank: 'STB', stb: 'STB',
    vib: 'VIB',
    hdbank: 'HDB',
    shb: 'SHB',
    msb: 'MSB',
    ocb: 'OCB',
    lpbank: 'LPB', lienviet: 'LPB', lpb: 'LPB',
    seabank: 'SEAB',
    eximbank: 'EIB',
    scb: 'SCB',
    cake: 'CAKE',
    timo: 'TIMO'
  };

  let vietQrCode = '';
  for (const [k, code] of Object.entries(bankCodeMap)) {
    if (rawBank.includes(k)) {
      vietQrCode = code;
      break;
    }
  }

  const monthDisp = invoice.month_display || formatMonthDisplay(invoice.month_key);
  const transferContent = `Hoc phi Hoa T${monthDisp} ${invoice.student_name || ''}`.trim();
  const remaining = Math.max(0, Number(invoice.remaining_amount ?? ((invoice.total_amount || 0) - (invoice.paid_amount || 0))));
  const accNo = String(settings?.bank_account_no || '').trim();
  const accName = String(settings?.bank_account_name || '').trim();

  const qrUrl =
    vietQrCode && accNo && remaining > 0 && invoice.payment_status !== 'paid'
      ? `https://img.vietqr.io/image/${vietQrCode}-${encodeURIComponent(accNo)}-compact2.png?amount=${remaining}&addInfo=${encodeURIComponent(transferContent)}&accountName=${encodeURIComponent(accName)}`
      : '';

  return { qrUrl, transferContent, vietQrCode };
}

/**
 * Tạo nội dung tin nhắn Zalo từ Mẫu tin nhắn chung (hỗ trợ các biến thay thế tiếng Việt dễ nhớ)
 */
function buildZaloMessage({ invoice, items, settings, publicUrl, template, allSettings }) {
  const rawTemplate =
    (template && String(template).trim()) ||
    (allSettings?.zalo_message_template && String(allSettings.zalo_message_template).trim()) ||
    (settings?.zalo_message_template && String(settings.zalo_message_template).trim()) ||
    db.DEFAULT_ZALO_TEMPLATE;

  const parentGreeting = invoice.parent_name
    ? `Dạ chào ${invoice.parent_name} (phụ huynh em ${invoice.student_name}),`
    : `Dạ chào Quý phụ huynh em ${invoice.student_name},`;

  const classLines = (items || []).map((it) => {
    let datesList = [];
    if (Array.isArray(it.attended_dates)) {
      datesList = it.attended_dates;
    } else if (it.attended_dates_json) {
      try {
        datesList = JSON.parse(it.attended_dates_json || '[]');
      } catch (_) {
        datesList = [];
      }
    }
    const shortDates = datesList.map(formatShortDayMonth).join(', ');
    return `• ${it.class_name_snapshot}: ${it.sessions_count} buổi × ${formatVND(it.unit_price)} = ${formatVND(it.subtotal)}${shortDates ? ` (Ngày học: ${shortDates})` : ''}`;
  });

  const remaining = Math.max(0, (invoice.total_amount || 0) - (invoice.paid_amount || 0));
  let totalSummaryLine;
  if (invoice.paid_amount > 0 && remaining > 0) {
    totalSummaryLine = `Tổng cộng: ${formatVND(invoice.total_amount)} (Đã đóng: ${formatVND(invoice.paid_amount)} — Còn lại: ${formatVND(remaining)})`;
  } else if (invoice.payment_status === 'paid') {
    totalSummaryLine = `Tổng cộng: ${formatVND(invoice.total_amount)} (Đã hoàn thành học phí)`;
  } else {
    totalSummaryLine = `Tổng học phí: ${formatVND(invoice.total_amount)}`;
  }

  let bankLine = '';
  if (settings?.bank_name && settings?.bank_account_no) {
    const holder = settings.bank_account_name ? ` (${settings.bank_account_name})` : '';
    bankLine = `🏦 Chuyển khoản: ${settings.bank_name} - ${settings.bank_account_no}${holder}`;
  }

  const replacements = {
    '{loi_chao}': parentGreeting,
    '{phu_huynh}': invoice.parent_name || 'Quý phụ huynh',
    '{hoc_sinh}': invoice.student_name || '',
    '{thang}': formatMonthDisplay(invoice.month_key),
    '{so_buoi}': String(invoice.total_sessions || 0),
    '{chi_tiet_lop}': classLines.join('\n'),
    '{tong_tien}': formatVND(invoice.total_amount || 0),
    '{da_dong}': formatVND(invoice.paid_amount || 0),
    '{con_can_dong}': formatVND(remaining),
    '{dong_tong_tien}': totalSummaryLine,
    '{link_phieu}': publicUrl || '',
    '{ngan_hang}': bankLine,
    '{loi_nhan}': settings?.invoice_footer_note || ''
  };

  let rendered = rawTemplate;
  for (const [tag, val] of Object.entries(replacements)) {
    rendered = rendered.split(tag).join(val);
  }

  return rendered
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line, idx, arr) => {
      if (line.trim() !== '') return true;
      return idx > 0 && arr[idx - 1].trim() !== '';
    })
    .join('\n')
    .trim();
}

/**
 * Truy vấn bảng tổng hợp học phí của một tháng kèm thống kê và nội dung Zalo cho từng học sinh
 */
async function getMonthTuitionOverview(monthKey, baseOrigin = '') {
  const monthInfo = getMonthRange(monthKey);

  const [
    invoiceDocs,
    liveSettings,
    plannedSessionsCount,
    overduePlannedSessionsCount,
    completedSessionsCount
  ] = await Promise.all([
    Invoice.find({ month_key: monthKey })
      .populate('student_id', 'full_name grade school parent_name parent_phone')
      .lean(),
    db.getSettingsMap(),
    Session.countDocuments({
      session_date: { $gte: monthInfo.startDate, $lte: monthInfo.endDate },
      status: 'planned'
    }),
    Session.countDocuments(
      buildOverduePlannedQuery({ fromDate: monthInfo.startDate, toDate: monthInfo.endDate })
    ),
    Session.countDocuments({
      session_date: { $gte: monthInfo.startDate, $lte: monthInfo.endDate },
      status: 'completed'
    })
  ]);

  const statusOrder = { unpaid: 0, partial: 1, paid: 2 };
  const invoices = invoiceDocs
    .filter((doc) => doc.student_id)
    .map((doc) => {
      const st = doc.student_id;
      const items = (doc.items || []).map((it) => ({
        ...it,
        class_id: String(it.class_id),
        attended_dates: Array.isArray(it.attended_dates) ? it.attended_dates : []
      }));
      return {
        ...doc,
        id: String(doc._id),
        student_id: String(st._id),
        student_name: st.full_name || '',
        student_grade: st.grade || '',
        student_school: st.school || '',
        parent_name: st.parent_name || '',
        parent_phone: st.parent_phone || '',
        items
      };
    })
    .sort((a, b) => {
      const sa = statusOrder[a.payment_status] ?? 2;
      const sb = statusOrder[b.payment_status] ?? 2;
      if (sa !== sb) return sa - sb;
      return a.student_name.localeCompare(b.student_name, 'vi');
    });

  let totalSessions = 0;
  let totalBilled = 0;
  let totalCollected = 0;
  let totalUnpaid = 0;
  let paidCount = 0;
  let unpaidCount = 0;
  let lockedCount = 0;

  for (const inv of invoices) {
    inv.remaining_amount = Math.max(0, inv.total_amount - inv.paid_amount);

    const normalizedParentPhone = normalizePhone(inv.parent_phone);
    inv.zalo_chat_url = normalizedParentPhone
      ? `https://zalo.me/${normalizedParentPhone}`
      : '';

    const publicUrl = baseOrigin
      ? `${baseOrigin.replace(/\/$/, '')}/p/${inv.share_token}`
      : `/p/${inv.share_token}`;
    inv.public_url = publicUrl;

    const receiptSettings = await resolveReceiptSettings(inv.bank_snapshot, liveSettings);
    const qrInfo = buildVietQrInfo({ invoice: inv, settings: receiptSettings });
    inv.qr_url = qrInfo.qrUrl;
    inv.qr_proxy_url = qrInfo.qrUrl ? `/p/${inv.share_token}/qr` : '';
    inv.transfer_content = qrInfo.transferContent;
    inv.bank_display =
      receiptSettings?.bank_name && receiptSettings?.bank_account_no
        ? `${receiptSettings.bank_name} · ${receiptSettings.bank_account_no}`
        : '';

    inv.generated_zalo_message = buildZaloMessage({
      invoice: inv,
      items: inv.items,
      settings: receiptSettings,
      publicUrl,
      allSettings: liveSettings
    });
    inv.has_custom_zalo = Boolean(inv.custom_zalo_message && inv.custom_zalo_message.trim());
    inv.zalo_message = inv.has_custom_zalo
      ? inv.custom_zalo_message
      : inv.generated_zalo_message;

    totalSessions += inv.total_sessions;
    totalBilled += inv.total_amount;
    totalCollected += inv.paid_amount;
    totalUnpaid += inv.remaining_amount;
    if (inv.payment_status === 'paid') paidCount++;
    else unpaidCount++;
    if (inv.is_locked === 1) lockedCount++;
  }

  return {
    monthInfo,
    invoices,
    summary: {
      invoiceCount: invoices.length,
      totalSessions,
      totalBilled,
      totalCollected,
      totalUnpaid,
      paidCount,
      unpaidCount,
      lockedCount,
      allLocked: invoices.length > 0 && lockedCount === invoices.length,
      plannedSessionsCount,
      overduePlannedSessionsCount,
      completedSessionsCount
    }
  };
}

/**
 * Đánh dấu đã đóng đủ học phí (1 chạm)
 */
async function markInvoicePaidFull(invoiceId, { paymentMethod = 'transfer', note } = {}) {
  if (!db.isValidId(invoiceId)) {
    throw new BusinessError('Không tìm thấy phiếu học phí.', 'INVOICE_NOT_FOUND');
  }
  const inv = await Invoice.findById(invoiceId);
  if (!inv) {
    throw new BusinessError('Không tìm thấy phiếu học phí.', 'INVOICE_NOT_FOUND');
  }

  const method = ['transfer', 'cash'].includes(paymentMethod) ? paymentMethod : 'transfer';
  inv.paid_amount = inv.total_amount;
  inv.payment_status = 'paid';
  inv.payment_method = method;
  inv.paid_at = db.nowLocalISO();
  if (note !== undefined) inv.note = String(note).trim();

  await inv.save();
  const obj = inv.toObject();
  return { ...obj, id: String(obj._id), student_id: String(obj.student_id) };
}

/**
 * Ghi nhận số tiền đã đóng tuỳ chỉnh (đóng một phần hoặc đóng đủ)
 */
async function recordInvoicePayment(invoiceId, { paidAmount, paymentMethod = 'transfer', note }) {
  if (!db.isValidId(invoiceId)) {
    throw new BusinessError('Không tìm thấy phiếu học phí.', 'INVOICE_NOT_FOUND');
  }
  const inv = await Invoice.findById(invoiceId);
  if (!inv) {
    throw new BusinessError('Không tìm thấy phiếu học phí.', 'INVOICE_NOT_FOUND');
  }

  const raw = String(paidAmount ?? '').replace(/[.,\s]/g, '');
  const amount = raw === '' ? NaN : Number(raw);
  if (!Number.isInteger(amount) || amount < 0) {
    throw new BusinessError('Số tiền thanh toán phải là số nguyên không âm.', 'INVALID_AMOUNT');
  }

  inv.paid_amount = amount;
  inv.payment_status = computePaymentStatus(inv.total_amount, amount);
  inv.payment_method =
    amount === 0 ? '' : ['transfer', 'cash'].includes(paymentMethod) ? paymentMethod : 'transfer';
  inv.paid_at = amount > 0 ? db.nowLocalISO() : null;
  if (note !== undefined) inv.note = String(note).trim();

  await inv.save();
  const obj = inv.toObject();
  return { ...obj, id: String(obj._id), student_id: String(obj.student_id) };
}

/**
 * Huỷ đánh dấu đã thu (đưa về chưa đóng 0đ khi bấm nhầm)
 */
async function resetInvoicePayment(invoiceId) {
  if (!db.isValidId(invoiceId)) {
    throw new BusinessError('Không tìm thấy phiếu học phí.', 'INVOICE_NOT_FOUND');
  }
  const res = await Invoice.updateOne(
    { _id: invoiceId },
    {
      $set: {
        paid_amount: 0,
        payment_status: 'unpaid',
        payment_method: '',
        paid_at: null
      }
    }
  );
  if (res.matchedCount === 0) {
    throw new BusinessError('Không tìm thấy phiếu học phí.', 'INVOICE_NOT_FOUND');
  }
}

/**
 * Khoá hoặc mở khoá 1 phiếu học phí
 */
async function setInvoiceLock(invoiceId, isLocked) {
  if (!db.isValidId(invoiceId)) {
    throw new BusinessError('Không tìm thấy phiếu học phí.', 'INVOICE_NOT_FOUND');
  }
  const res = await Invoice.updateOne(
    { _id: invoiceId },
    { $set: { is_locked: isLocked ? 1 : 0 } }
  );
  if (res.matchedCount === 0) {
    throw new BusinessError('Không tìm thấy phiếu học phí.', 'INVOICE_NOT_FOUND');
  }
}

/**
 * Khoá hoặc mở khoá toàn bộ phiếu học phí của một tháng
 */
async function setMonthLock(monthKey, isLocked) {
  getMonthRange(monthKey);
  const res = await Invoice.updateMany(
    { month_key: monthKey },
    { $set: { is_locked: isLocked ? 1 : 0 } }
  );
  return Number(res.modifiedCount || 0);
}

/**
 * Lưu mẫu tin nhắn Zalo chung cho toàn bộ hệ thống (hoặc khôi phục mặc định nếu resetDefault = true)
 */
async function saveZaloTemplate(templateText, { resetDefault = false } = {}) {
  const nextVal = resetDefault
    ? db.DEFAULT_ZALO_TEMPLATE
    : String(templateText || '').trim() || db.DEFAULT_ZALO_TEMPLATE;

  await db.setSetting('zalo_message_template', nextVal);
  return nextVal;
}

/**
 * Lưu nội dung tin nhắn Zalo chỉnh riêng cho từng phiếu (truyền chuỗi rỗng để quay về mẫu chung)
 */
async function saveCustomZaloMessage(invoiceId, customMessage) {
  if (!db.isValidId(invoiceId)) {
    throw new BusinessError('Không tìm thấy phiếu học phí.', 'INVOICE_NOT_FOUND');
  }
  const cleaned = String(customMessage || '').trim();
  const res = await Invoice.updateOne(
    { _id: invoiceId },
    { $set: { custom_zalo_message: cleaned } }
  );
  if (res.matchedCount === 0) {
    throw new BusinessError('Không tìm thấy phiếu học phí.', 'INVOICE_NOT_FOUND');
  }
  return cleaned;
}

/**
 * Đánh dấu đã gửi phiếu qua Zalo cho phụ huynh (đồng thời lưu lại nội dung tin nhắn đã chỉnh nếu có truyền kèm)
 */
async function markZaloSent(invoiceId, customMessage = undefined) {
  if (!db.isValidId(invoiceId)) {
    throw new BusinessError('Không tìm thấy phiếu học phí.', 'INVOICE_NOT_FOUND');
  }
  const updateFields = { zalo_sent_at: db.nowLocalISO() };
  if (customMessage !== undefined) {
    updateFields.custom_zalo_message = String(customMessage || '').trim();
  }
  const res = await Invoice.updateOne({ _id: invoiceId }, { $set: updateFields });
  if (res.matchedCount === 0) {
    throw new BusinessError('Không tìm thấy phiếu học phí.', 'INVOICE_NOT_FOUND');
  }
}

/**
 * Đổi mã link chia sẻ mới (vô hiệu hoá link cũ nếu cần)
 */
async function rotateShareToken(invoiceId) {
  if (!db.isValidId(invoiceId)) {
    throw new BusinessError('Không tìm thấy phiếu học phí.', 'INVOICE_NOT_FOUND');
  }
  const newToken = generateShareToken();
  const res = await Invoice.updateOne(
    { _id: invoiceId },
    { $set: { share_token: newToken } }
  );
  if (res.matchedCount === 0) {
    throw new BusinessError('Không tìm thấy phiếu học phí.', 'INVOICE_NOT_FOUND');
  }
  return newToken;
}

/**
 * Lấy dữ liệu trang Phiếu học phí chỉ xem cho phụ huynh theo mã `share_token`
 * Chỉ trả về đúng thông tin của học sinh đó, không lộ bất kỳ dữ liệu nội bộ nào khác.
 */
async function getPublicReceiptByToken(shareToken) {
  const token = String(shareToken || '').trim();
  if (!/^[a-f0-9]{24,64}$/.test(token)) {
    return null;
  }

  const doc = await Invoice.findOne({ share_token: token })
    .populate('student_id', 'full_name grade parent_name')
    .lean();

  if (!doc || !doc.student_id) return null;

  const st = doc.student_id;
  const invoice = {
    id: String(doc._id),
    month_key: doc.month_key,
    share_token: doc.share_token,
    total_sessions: doc.total_sessions,
    total_amount: doc.total_amount,
    paid_amount: doc.paid_amount,
    payment_status: doc.payment_status,
    paid_at: doc.paid_at,
    payment_method: doc.payment_method,
    bank_snapshot: doc.bank_snapshot,
    note: doc.note,
    updated_at: doc.updated_at,
    student_name: st.full_name,
    student_grade: st.grade,
    parent_name: st.parent_name
  };

  const items = (doc.items || []).map((it) => {
    const dates = Array.isArray(it.attended_dates) ? it.attended_dates : [];
    return {
      class_name_snapshot: it.class_name_snapshot,
      sessions_count: it.sessions_count,
      unit_price: it.unit_price,
      subtotal: it.subtotal,
      attended_dates: dates,
      attended_dates_formatted: dates.map(formatDate)
    };
  });

  const settings = await resolveReceiptSettings(invoice.bank_snapshot);
  invoice.remaining_amount = Math.max(0, invoice.total_amount - invoice.paid_amount);
  invoice.month_display = formatMonthDisplay(invoice.month_key);
  const qrInfo = buildVietQrInfo({ invoice, settings });
  invoice.qr_url = qrInfo.qrUrl;
  invoice.qr_proxy_url = qrInfo.qrUrl ? `/p/${invoice.share_token}/qr` : '';
  invoice.transfer_content = qrInfo.transferContent;

  return {
    invoice,
    items,
    settings
  };
}

/**
 * Xuất bảng học phí tháng ra CSV chuẩn UTF-8 BOM (mở trực tiếp bằng Microsoft Excel tiếng Việt không lỗi font)
 */
async function exportMonthCsvBuffer(monthKey) {
  const { invoices } = await getMonthTuitionOverview(monthKey);

  const escapeCsv = (val) => {
    const str = String(val ?? '');
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const headers = [
    'STT',
    'Tháng',
    'Họ tên học sinh',
    'Khối',
    'Phụ huynh',
    'SĐT Phụ huynh',
    'Chi tiết lớp & buổi học',
    'Tổng số buổi',
    'Tổng học phí (VNĐ)',
    'Đã đóng (VNĐ)',
    'Còn nợ (VNĐ)',
    'Trạng thái',
    'Hình thức đóng',
    'Đã gửi Zalo',
    'Ghi chú'
  ];

  const rows = [headers.map(escapeCsv).join(',')];

  invoices.forEach((inv, idx) => {
    const detailText = inv.items
      .map((it) => `${it.class_name_snapshot}: ${it.sessions_count}b x ${it.unit_price}`)
      .join(' | ');
    const statusLabel =
      inv.payment_status === 'paid'
        ? 'Đã đóng đủ'
        : inv.payment_status === 'partial'
          ? 'Đóng một phần'
          : 'Chưa đóng';
    const methodLabel =
      inv.payment_method === 'transfer'
        ? 'Chuyển khoản'
        : inv.payment_method === 'cash'
          ? 'Tiền mặt'
          : '';

    const line = [
      idx + 1,
      inv.month_key,
      inv.student_name,
      inv.student_grade,
      inv.parent_name,
      inv.parent_phone ? `'${inv.parent_phone}` : '',
      detailText,
      inv.total_sessions,
      inv.total_amount,
      inv.paid_amount,
      inv.remaining_amount,
      statusLabel,
      methodLabel,
      inv.zalo_sent_at ? 'Đã gửi' : 'Chưa gửi',
      inv.note
    ];
    rows.push(line.map(escapeCsv).join(','));
  });

  const csvContent = '\uFEFF' + rows.join('\r\n');
  return Buffer.from(csvContent, 'utf8');
}

module.exports = {
  summarizeMonth,
  getMonthTuitionOverview,
  markInvoicePaidFull,
  recordInvoicePayment,
  resetInvoicePayment,
  setInvoiceLock,
  setMonthLock,
  saveZaloTemplate,
  saveCustomZaloMessage,
  markZaloSent,
  rotateShareToken,
  getPublicReceiptByToken,
  buildZaloMessage,
  buildVietQrInfo,
  exportMonthCsvBuffer
};
