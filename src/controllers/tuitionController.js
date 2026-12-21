const db = require('../config/db');
const { currentMonthKey } = require('../utils/format');
const tuitionService = require('../services/tuitionService');

function getBaseOrigin(req) {
  const configured = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  const host = req.get('host');
  if (!host) return '';
  return `${req.protocol}://${host}`;
}

async function getTuitionIndex(req, res) {
  const monthKey = /^\d{4}-\d{2}$/.test(String(req.query.month || ''))
    ? String(req.query.month)
    : currentMonthKey();

  await tuitionService.summarizeMonth(monthKey);

  const [data, settingsMap] = await Promise.all([
    tuitionService.getMonthTuitionOverview(monthKey, getBaseOrigin(req)),
    db.getSettingsMap()
  ]);

  return res.render('tuition/index', {
    title: `Học phí tháng ${monthKey}`,
    monthKey,
    monthInfo: data.monthInfo,
    invoices: data.invoices,
    summary: data.summary,
    zaloTemplate: settingsMap.zalo_message_template || db.DEFAULT_ZALO_TEMPLATE,
    defaultZaloTemplate: db.DEFAULT_ZALO_TEMPLATE
  });
}

async function postSummarize(req, res) {
  const monthKey = String(req.body.month_key || '').trim() || currentMonthKey();
  try {
    const r = await tuitionService.summarizeMonth(monthKey);
    let msg = `Đã tổng kết tháng ${monthKey}: tạo mới ${r.createdCount} phiếu, cập nhật ${r.updatedCount} phiếu`;
    if (r.removedZeroCount > 0) msg += `, dọn ${r.removedZeroCount} phiếu 0 buổi`;
    if (r.skippedLockedCount > 0) msg += `, giữ nguyên ${r.skippedLockedCount} phiếu đã khoá sổ`;
    msg += '.';
    req.flash('success', msg);
  } catch (err) {
    req.flash('error', err.message || 'Không thể tổng kết học phí tháng.');
  }
  return res.redirect(`/tuition?month=${monthKey}`);
}

async function postMarkPaidFull(req, res) {
  const id = String(req.params.id || '').trim();
  const monthKey = String(req.body.month_key || currentMonthKey());
  const method = String(req.body.payment_method || 'transfer');

  try {
    await tuitionService.markInvoicePaidFull(id, { paymentMethod: method });
    req.flash('success', 'Đã ghi nhận học sinh đóng đủ học phí.');
  } catch (err) {
    req.flash('error', err.message || 'Không thể cập nhật thanh toán.');
  }
  return res.redirect(`/tuition?month=${monthKey}`);
}

async function postRecordPayment(req, res) {
  const id = String(req.params.id || '').trim();
  const monthKey = String(req.body.month_key || currentMonthKey());

  try {
    await tuitionService.recordInvoicePayment(id, {
      paidAmount: req.body.paid_amount,
      paymentMethod: req.body.payment_method,
      note: req.body.note
    });
    req.flash('success', 'Đã cập nhật số tiền thanh toán.');
  } catch (err) {
    req.flash('error', err.message || 'Không thể cập nhật thanh toán.');
  }
  return res.redirect(`/tuition?month=${monthKey}`);
}

async function postResetPayment(req, res) {
  const id = String(req.params.id || '').trim();
  const monthKey = String(req.body.month_key || currentMonthKey());

  try {
    await tuitionService.resetInvoicePayment(id);
    req.flash('success', 'Đã đưa phiếu về trạng thái Chưa đóng.');
  } catch (err) {
    req.flash('error', err.message || 'Không thể đặt lại trạng thái thanh toán.');
  }
  return res.redirect(`/tuition?month=${monthKey}`);
}

async function postToggleMonthLock(req, res) {
  const monthKey = String(req.body.month_key || currentMonthKey());
  const lock = req.body.lock === '1';

  try {
    const count = await tuitionService.setMonthLock(monthKey, lock);
    req.flash(
      'success',
      lock
        ? `Đã khoá sổ ${count} phiếu học phí tháng ${monthKey}.`
        : `Đã mở khoá ${count} phiếu học phí tháng ${monthKey}.`
    );
  } catch (err) {
    req.flash('error', err.message || 'Không thể thay đổi trạng thái khoá sổ.');
  }
  return res.redirect(`/tuition?month=${monthKey}`);
}

async function postSaveZaloTemplate(req, res) {
  const monthKey = String(req.body.month_key || currentMonthKey());
  const resetDefault = req.body.reset_default === '1';

  try {
    await tuitionService.saveZaloTemplate(req.body.zalo_message_template, { resetDefault });
    req.flash(
      'success',
      resetDefault
        ? 'Đã khôi phục mẫu tin nhắn Zalo mặc định.'
        : 'Đã lưu mẫu tin nhắn Zalo chung cho toàn bộ học sinh.'
    );
  } catch (err) {
    req.flash('error', err.message || 'Không thể lưu mẫu tin nhắn Zalo.');
  }
  return res.redirect(`/tuition?month=${monthKey}`);
}

async function postSaveInvoiceZaloMessage(req, res) {
  const id = String(req.params.id || '').trim();
  const monthKey = String(req.body.month_key || currentMonthKey());
  const resetToTemplate = req.body.reset_to_template === '1';
  const msgToSave = resetToTemplate ? '' : req.body.custom_message;

  try {
    const saved = await tuitionService.saveCustomZaloMessage(id, msgToSave);
    if (req.headers.accept && req.headers.accept.includes('application/json')) {
      return res.json({ ok: true, hasCustom: Boolean(saved) });
    }
    req.flash(
      'success',
      resetToTemplate
        ? 'Đã đặt lại nội dung tin nhắn theo mẫu chung.'
        : 'Đã lưu nội dung tin nhắn riêng cho học sinh này.'
    );
  } catch (err) {
    if (req.headers.accept && req.headers.accept.includes('application/json')) {
      return res.status(400).json({ ok: false, message: err.message });
    }
    req.flash('error', err.message || 'Không thể lưu nội dung tin nhắn.');
  }
  return res.redirect(`/tuition?month=${monthKey}`);
}

async function postMarkZaloSent(req, res) {
  const id = String(req.params.id || '').trim();
  const monthKey = String(req.body.month_key || currentMonthKey());
  const customMessage =
    req.body.custom_message !== undefined ? String(req.body.custom_message) : undefined;

  try {
    await tuitionService.markZaloSent(id, customMessage);
    if (req.headers.accept && req.headers.accept.includes('application/json')) {
      return res.json({ ok: true });
    }
    req.flash('success', 'Đã đánh dấu Đã gửi Zalo.');
  } catch (err) {
    if (req.headers.accept && req.headers.accept.includes('application/json')) {
      return res.status(400).json({ ok: false, message: err.message });
    }
    req.flash('error', err.message || 'Không thể đánh dấu đã gửi.');
  }
  return res.redirect(`/tuition?month=${monthKey}`);
}

async function postRotateToken(req, res) {
  const id = String(req.params.id || '').trim();
  const monthKey = String(req.body.month_key || currentMonthKey());

  try {
    await tuitionService.rotateShareToken(id);
    req.flash('success', 'Đã tạo link xem phiếu mới (link cũ không còn truy cập được).');
  } catch (err) {
    req.flash('error', err.message || 'Không thể đổi link phiếu.');
  }
  return res.redirect(`/tuition?month=${monthKey}`);
}

async function getExportCsv(req, res) {
  const monthKey = /^\d{4}-\d{2}$/.test(String(req.query.month || ''))
    ? String(req.query.month)
    : currentMonthKey();

  try {
    const buffer = await tuitionService.exportMonthCsvBuffer(monthKey);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="hoc-phi-${monthKey}.csv"`);
    return res.send(buffer);
  } catch (err) {
    req.flash('error', err.message || 'Không thể xuất file Excel.');
    return res.redirect(`/tuition?month=${monthKey}`);
  }
}

async function getPublicReceipt(req, res) {
  const data = await tuitionService.getPublicReceiptByToken(req.params.token);
  if (!data) {
    return res.status(404).render('errors/error', {
      layout: false,
      statusCode: 404,
      title: 'Không tìm thấy phiếu học phí',
      message: 'Đường dẫn phiếu học phí không tồn tại hoặc đã được gia sư thay đổi.'
    });
  }

  return res.render('tuition/public-receipt', {
    layout: false,
    title: `Phiếu học phí tháng ${data.invoice.month_display} — ${data.invoice.student_name}`,
    invoice: data.invoice,
    items: data.items,
    settings: data.settings
  });
}

const qrBinaryCache = new Map();
const QR_CACHE_TTL_MS = 30 * 60 * 1000;
const QR_CACHE_MAX_ITEMS = 120;

async function getPublicReceiptQr(req, res) {
  const data = await tuitionService.getPublicReceiptByToken(req.params.token);
  if (!data || !data.invoice || !data.invoice.qr_url) {
    return res.status(404).end();
  }

  const qrUrl = data.invoice.qr_url;
  const now = Date.now();
  const cached = qrBinaryCache.get(qrUrl);
  if (cached && now < cached.expiresAt) {
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.send(cached.buffer);
  }

  try {
    const upstream = await fetch(qrUrl);
    if (!upstream.ok) {
      return res.redirect(qrUrl);
    }
    const contentType = upstream.headers.get('content-type') || 'image/svg+xml; charset=utf-8';
    const buffer = Buffer.from(await upstream.arrayBuffer());

    if (qrBinaryCache.size >= QR_CACHE_MAX_ITEMS) {
      const oldestKey = qrBinaryCache.keys().next().value;
      if (oldestKey !== undefined) qrBinaryCache.delete(oldestKey);
    }
    qrBinaryCache.set(qrUrl, {
      buffer,
      contentType,
      expiresAt: now + QR_CACHE_TTL_MS
    });

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.send(buffer);
  } catch (_) {
    return res.redirect(qrUrl);
  }
}

module.exports = {
  getTuitionIndex,
  postSummarize,
  postMarkPaidFull,
  postRecordPayment,
  postResetPayment,
  postToggleMonthLock,
  postSaveZaloTemplate,
  postSaveInvoiceZaloMessage,
  postMarkZaloSent,
  postRotateToken,
  getExportCsv,
  getPublicReceipt,
  getPublicReceiptQr
};
