const db = require('../config/db');
const { Student, Class, Session, Invoice } = db.models;
const { todayISO, currentMonthKey } = require('../utils/format');
const scheduleService = require('../services/scheduleService');

async function getDashboard(req, res) {
  const today = todayISO();
  const monthKey = currentMonthKey();

  await Promise.all([
    scheduleService.cleanupCancelledSessionAttendances(),
    scheduleService.autoEnsureSessionsForRange({ fromDate: today, toDate: today })
  ]);

  const overdueQuery = scheduleService.buildOverduePlannedQuery();

  const [
    activeStudents,
    activeClasses,
    todaySessionDocs,
    overduePlannedDocs,
    overduePlannedCount,
    monthInvoices,
    unpaidInvoiceDocs,
    recentRevenuesAgg
  ] = await Promise.all([
    Student.countDocuments({ status: 'active' }),
    Class.countDocuments({ status: 'active' }),
    Session.find({ session_date: today, status: { $ne: 'cancelled' } })
      .populate('class_id', 'name class_type location')
      .sort({ start_time: 1 })
      .lean(),
    Session.find(overdueQuery)
      .populate('class_id', 'name')
      .sort({ session_date: -1, start_time: -1 })
      .limit(6)
      .lean(),
    Session.countDocuments(overdueQuery),
    Invoice.find({ month_key: monthKey }).select('total_amount paid_amount payment_status').lean(),
    Invoice.find({
      payment_status: { $ne: 'paid' },
      $expr: { $gt: ['$total_amount', '$paid_amount'] }
    })
      .populate('student_id', 'full_name parent_name parent_phone')
      .sort({ month_key: -1 })
      .lean(),
    Invoice.aggregate([
      {
        $group: {
          _id: '$month_key',
          invoice_count: { $sum: 1 },
          total_billed: { $sum: '$total_amount' },
          total_collected: { $sum: '$paid_amount' }
        }
      },
      { $sort: { _id: -1 } },
      { $limit: 6 }
    ])
  ]);

  const todaySessions = todaySessionDocs.map((s) => {
    const hasClass = Boolean(s.class_id && s.class_id._id);
    return {
      ...s,
      id: String(s._id),
      is_trial: !hasClass || Boolean(s.is_trial),
      class_id: hasClass ? String(s.class_id._id) : null,
      class_name: hasClass ? s.class_id.name : s.custom_title || 'Lớp ngoài / Học thử',
      class_type: hasClass ? s.class_id.class_type || 'group' : 'trial',
      location: hasClass ? s.class_id.location || '' : s.location || ''
    };
  });

  const overduePlannedSessions = overduePlannedDocs.map((s) => ({
    id: String(s._id),
    session_date: s.session_date,
    start_time: s.start_time,
    end_time: s.end_time,
    class_name: s.class_id?.name || s.custom_title || 'Lớp ngoài / Học thử'
  }));

  let totalBilled = 0;
  let totalCollected = 0;
  let totalUnpaid = 0;
  let unpaidCount = 0;
  for (const inv of monthInvoices) {
    totalBilled += inv.total_amount || 0;
    totalCollected += inv.paid_amount || 0;
    if (inv.payment_status !== 'paid') {
      totalUnpaid += Math.max(0, (inv.total_amount || 0) - (inv.paid_amount || 0));
      if ((inv.total_amount || 0) > 0) unpaidCount++;
    }
  }

  const unpaidInvoices = unpaidInvoiceDocs
    .filter((i) => i.student_id)
    .map((i) => ({
      ...i,
      id: String(i._id),
      student_id: String(i.student_id._id),
      student_name: i.student_id.full_name || '',
      parent_name: i.student_id.parent_name || '',
      parent_phone: i.student_id.parent_phone || ''
    }))
    .sort((a, b) => {
      if (a.month_key !== b.month_key) return b.month_key.localeCompare(a.month_key);
      return a.student_name.localeCompare(b.student_name, 'vi');
    })
    .slice(0, 8);

  const recentRevenues = recentRevenuesAgg.map((r) => ({
    month_key: r._id,
    invoice_count: r.invoice_count,
    total_billed: r.total_billed,
    total_collected: r.total_collected
  }));

  return res.render('dashboard/index', {
    title: 'Tổng quan lớp học',
    today,
    monthKey,
    stats: {
      activeStudents,
      activeClasses,
      todaySessionCount: todaySessions.length,
      totalBilled,
      totalCollected,
      totalUnpaid,
      unpaidCount
    },
    todaySessions,
    overduePlannedSessions,
    overduePlannedCount,
    unpaidInvoices,
    recentRevenues
  });
}

module.exports = {
  getDashboard
};
