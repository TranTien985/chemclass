# Kế hoạch Dự án: Web Quản lý Lớp Gia sư Hoá học

## 1. Phạm vi & Yêu cầu đã chốt
- **Người dùng:** Duy nhất 1 tài khoản gia sư, sử dụng chính trên **máy tính**. Phụ huynh không có tài khoản đăng nhập.
- **Loại lớp học:** Hỗ trợ cả lớp **1-1** và lớp **nhóm nhiều học sinh** (tuỳ chọn khi tạo lớp).
- **Quy tắc học phí:**
  - Thu học phí **1 tháng 1 lần** (cuối tháng bấm tổng kết).
  - Mỗi lớp có **đơn giá mỗi buổi** (có thể thay đổi bất kỳ lúc nào).
  - **Chỉ tính tiền các buổi học sinh CÓ MẶT.** Học sinh vắng (buổi không dạy) hoặc buổi gia sư huỷ **không tính tiền**.
  - **Không có giảm giá.**
  - Khi tạo buổi học / chốt hoá đơn tháng, hệ thống **lưu cứng đơn giá tại thời điểm đó** (`fee_per_session` / `unit_price`) để việc tăng/giảm giá sau này không làm lệch số liệu các tháng cũ.
- **Gửi phiếu học phí qua Zalo (Cách A - Bán tự động):**
  - Sau khi tổng kết tháng, mỗi phiếu học phí có **link xem riêng** (`/p/:shareToken`, mã ngẫu nhiên an toàn, chỉ xem, không cần đăng nhập) kèm thông tin chi tiết ngày học, số buổi, thành tiền, STK ngân hàng.
  - Bấm nút **"Gửi Zalo"**: tự động copy nội dung tóm tắt + link phiếu vào clipboard và mở `https://zalo.me/<SĐT_phụ_huynh>` để dán (`Ctrl+V`) và gửi nhanh. Có đánh dấu trạng thái "Đã gửi Zalo".
- **Triển khai sau khi hoàn thiện:** VPS + Tên miền riêng + HTTPS + Sao lưu tự động file SQLite.

## 2. Kiến trúc & Công nghệ
- **Backend:** Node.js + ExpressJS (CommonJS)
- **Database:** SQLite (`data/app.db`) — gọn nhẹ, toàn vẹn quan hệ (FOREIGN KEY + TRANSACTION), sao lưu chỉ cần copy 1 file.
- **View Engine:** EJS + `express-ejs-layouts` + Bootstrap 5 + Bootstrap Icons (giao diện tiếng Việt, tối ưu màn hình máy tính, sắc xanh Hoá học dễ nhìn).
- **Bảo mật:** Session cookie `httpOnly`, mật khẩu mã hoá `bcryptjs`, `helmet`, `express-rate-limit` chống dò mật khẩu, bảo vệ CSRF.

## 3. Lộ trình 5 Bước & Phân công Model
- **Bước 1 (Khởi tạo, CSDL chuẩn, Đăng nhập, Khung giao diện):**
  - Thiết kế toàn bộ schema SQLite chuẩn cho cả 5 bước (Carbon) + dựng khung Express, Auth, Layout, Cài đặt cơ bản.
- **Bước 2 (Quản lý Học sinh & Lớp học):** *(Dùng Gemini 4 Hydrogen)*
  - CRUD Học sinh (tìm kiếm, lọc trạng thái, lưu trữ mềm).
  - CRUD Lớp học (1-1 / nhóm, giá mỗi buổi, lịch học cố định trong tuần, ghi danh học sinh vào lớp).
- **Bước 3 (Lịch dạy & Điểm danh):**
  - Thuật toán sinh buổi học tự động theo lịch tuần & phát hiện trùng giờ dạy *(Dùng Gemini 4 Carbon)*.
  - Giao diện Lịch tuần/tháng (FullCalendar) & màn hình Điểm danh nhanh từng buổi *(Dùng Gemini 4 Hydrogen)*.
- **Bước 4 (Học phí tháng & Gửi Zalo):**
  - Service tổng kết học phí tháng chính xác + kiểm thử tự động *(Dùng Gemini 4 Carbon)*.
  - Giao diện bảng học phí tháng, đánh dấu đã thu, trang phiếu công khai `/p/:token`, nút Gửi Zalo & Xuất Excel *(Dùng Gemini 4 Hydrogen)*.
- **Bước 5 (Hoàn thiện Dashboard, Sao lưu & Đưa lên VPS/Tên miền):** *(Dùng Gemini 4 Hydrogen)*
  - Hoàn thiện thống kê trang chủ, tải file backup `.db` trực tiếp trên web, cấu hình sản xuất (PM2 + Nginx + SSL).
