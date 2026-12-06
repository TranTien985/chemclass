require('dotenv').config();
const db = require('../src/config/db');
const { Student, Class, Enrollment, Session, Attendance, Invoice } = db.models;
const { todayISO } = require('../src/utils/format');
const scheduleService = require('../src/services/scheduleService');
const tuitionService = require('../src/services/tuitionService');

async function resetDemoCollections() {
  await Promise.all([
    Invoice.deleteMany({}),
    Attendance.deleteMany({}),
    Session.deleteMany({}),
    Enrollment.deleteMany({}),
    Class.deleteMany({}),
    Student.deleteMany({})
  ]);
}

async function seedDemoData() {
  await db.connectDB();

  try {
    const today = todayISO();

    // Làm sạch dữ liệu lớp/học sinh cũ (giữ nguyên tài khoản đăng nhập users & cài đặt settings)
    await resetDemoCollections();

    // Điền mẫu ngân hàng nếu đang trống
    const settings = await db.getSettingsMap();
    if (!settings.bank_name && !settings.bank_account_no) {
      await Promise.all([
        db.setSetting('bank_name', 'MB Bank'),
        db.setSetting('bank_account_no', '0987654321'),
        db.setSetting('bank_account_name', 'NGUYEN THI MINH')
      ]);
    }
    if (!settings.tutor_phone) {
      await db.setSetting('tutor_phone', '0987654321');
    }

    // Đúng 3 Học sinh & 3 Lớp Kèm 1-1 gọn gàng, trực quan
    const pairs = [
      {
        student: {
          full_name: 'Nguyễn Minh Anh',
          grade: '12',
          school: 'THPT Chu Văn An',
          student_phone: '0971100201',
          parent_name: 'Chị Hương (Mẹ)',
          parent_phone: '0912345601',
          note: 'Ôn thi đại học khối A, mục tiêu 9+ môn Hoá',
          status: 'active'
        },
        cls: {
          name: 'Kèm 1-1 — Nguyễn Minh Anh',
          class_type: 'one_on_one',
          grade: '12',
          fee_per_session: 300000,
          location: 'Nhà học sinh',
          start_date: '2026-11-01',
          status: 'active',
          note: 'Luyện chuyên sâu Este — Lipit, Peptit và đề thi thử THPTQG',
          schedules: [
            { day_of_week: 1, start_time: '18:00', end_time: '19:30' }, // Thứ 2
            { day_of_week: 4, start_time: '18:00', end_time: '19:30' } // Thứ 5
          ]
        },
        topics: [
          'Chuyên đề Este — Lipit vận dụng cao',
          'Cacbohiđrat & bài toán thuỷ phân',
          'Amin — Aminoaxit — Peptit',
          'Chữa đề thi thử Sở Hà Nội lần 1',
          'Bài toán Điện phân dung dịch',
          'Tổng ôn Học kỳ 1 — Đề số 02'
        ],
        absentDate: '2026-11-19'
      },
      {
        student: {
          full_name: 'Trần Bảo Nam',
          grade: '11',
          school: 'THPT Yên Hoà',
          student_phone: '0971100202',
          parent_name: 'Chị Lan (Mẹ)',
          parent_phone: '0912345602',
          note: 'Cần củng cố phần Hữu cơ 11 và bài tập tính toán',
          status: 'active'
        },
        cls: {
          name: 'Kèm 1-1 — Trần Bảo Nam',
          class_type: 'one_on_one',
          grade: '11',
          fee_per_session: 250000,
          location: 'Online Zoom',
          start_date: '2026-11-01',
          status: 'active',
          note: 'Bám sát chương trình Hoá 11 mới & kiểm tra cuối kỳ',
          schedules: [
            { day_of_week: 2, start_time: '19:00', end_time: '20:30' }, // Thứ 3
            { day_of_week: 5, start_time: '19:00', end_time: '20:30' } // Thứ 6
          ]
        },
        topics: [
          'Cân bằng hoá học & nguyên lý Le Chatelier',
          'Nitơ — Amoniac — Muối Amoni',
          'Axit Nitric & bài toán kim loại tác dụng HNO3',
          'Lưu huỳnh & Axit Sunfuric đặc nóng',
          'Đại cương Hoá học Hữu cơ'
        ],
        absentDate: null
      },
      {
        student: {
          full_name: 'Lê Thảo Vy',
          grade: '10',
          school: 'THPT Kim Liên',
          student_phone: '0971100203',
          parent_name: 'Anh Hùng (Bố)',
          parent_phone: '0912345603',
          note: 'Lấy chắc gốc từ đầu lớp 10, tiến bộ rất rõ',
          status: 'active'
        },
        cls: {
          name: 'Kèm 1-1 — Lê Thảo Vy',
          class_type: 'one_on_one',
          grade: '10',
          fee_per_session: 220000,
          location: 'Tại nhà cô',
          start_date: '2026-11-01',
          status: 'active',
          note: 'Cấu tạo nguyên tử, Liên kết hoá học và Phản ứng oxi hoá khử',
          schedules: [
            { day_of_week: 3, start_time: '18:00', end_time: '19:30' }, // Thứ 4
            { day_of_week: 0, start_time: '15:00', end_time: '16:30' } // Chủ nhật
          ]
        },
        topics: [
          'Cấu tạo nguyên tử & viết cấu hình electron',
          'Bảng tuần hoàn các nguyên tố hoá học',
          'Liên kết ion — Liên kết cộng hoá trị',
          'Cân bằng phản ứng oxi hoá khử',
          'Ôn tập kiểm tra Học kỳ 1'
        ],
        absentDate: '2026-11-18'
      }
    ];

    for (const item of pairs) {
      const studentDoc = await Student.create(item.student);
      const classDoc = await Class.create(item.cls);
      const studentId = String(studentDoc._id);
      const classId = String(classDoc._id);

      await Enrollment.create({
        class_id: classDoc._id,
        student_id: studentDoc._id,
        joined_date: item.cls.start_date,
        status: 'active'
      });

      await scheduleService.generateSessionsForRange({
        fromDate: '2026-11-01',
        toDate: '2026-12-31',
        classId
      });

      const pastSessions = await Session.find({
        class_id: classDoc._id,
        session_date: { $lt: today }
      })
        .sort({ session_date: 1 })
        .lean();

      for (let idx = 0; idx < pastSessions.length; idx++) {
        const sess = pastSessions[idx];
        const isAbsent = item.absentDate && sess.session_date === item.absentDate;
        await scheduleService.saveAttendance(String(sess._id), {
          topic: item.topics[idx % item.topics.length],
          note: isAbsent ? 'Học sinh xin nghỉ phép, không tính học phí' : '',
          records: [
            {
              studentId,
              status: isAbsent ? 'absent' : 'present',
              note: isAbsent ? 'Xin nghỉ ốm' : ''
            }
          ]
        });
      }
    }

    // Tổng kết tháng 11/2026: 2 em đã đóng đủ, 1 em chưa đóng
    await tuitionService.summarizeMonth('2026-11');
    const novInvoices = await Invoice.find({ month_key: '2026-11' })
      .sort({ _id: 1 })
      .lean();
    for (let idx = 0; idx < novInvoices.length; idx++) {
      const invId = String(novInvoices[idx]._id);
      await tuitionService.markZaloSent(invId);
      if (idx < 2) {
        await tuitionService.markInvoicePaidFull(invId, {
          paymentMethod: 'transfer',
          note: 'Phụ huynh chuyển khoản đủ'
        });
      }
    }

    // Tổng kết tạm tháng 12/2026
    await tuitionService.summarizeMonth('2026-12');
    const decInvoices = await Invoice.find({ month_key: '2026-12' })
      .sort({ _id: 1 })
      .lean();
    if (decInvoices[0]) {
      await tuitionService.markZaloSent(String(decInvoices[0]._id));
    }

    const [studentsCount, classesCount, sessionsCount, invoicesCount] = await Promise.all([
      Student.countDocuments(),
      Class.countDocuments(),
      Session.countDocuments(),
      Invoice.countDocuments()
    ]);

    console.log('=== ĐÃ NẠP GỌN 3 LỚP KÈM 1-1 VÀO MONGODB THÀNH CÔNG ===');
    console.log({
      students: studentsCount,
      classes: classesCount,
      sessions: sessionsCount,
      invoices: invoicesCount
    });
  } finally {
    await db.disconnectDB();
  }
}

seedDemoData().catch((err) => {
  console.error('Lỗi seed dữ liệu:', err);
  process.exit(1);
});
