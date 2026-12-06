# Hướng dẫn Deploy Web Quản lý Lớp Hoá lên Render + MongoDB Atlas (Miễn phí)

Hệ thống đã được chuyển sang **MongoDB Atlas (Cloud Database)** nên khi deploy lên **Render**, toàn bộ dữ liệu học sinh, lớp học, lịch dạy, điểm danh, học phí và phiên đăng nhập sẽ **an toàn tuyệt đối** ngay cả khi Render khởi động lại hoặc cập nhật code mới.

---

## Phần 1: Tạo Database miễn phí trên MongoDB Atlas (M0 Free)

1. Truy cập https://www.mongodb.com/cloud/atlas và đăng ký / đăng nhập tài khoản (có thể đăng nhập bằng Google).
2. Bấm **Create** (tạo Cluster mới):
   - Chọn gói **M0 (Free)** (miễn phí 512MB, dư dùng cho hàng trăm học sinh và nhiều năm lịch sử).
   - **Provider**: AWS -> **Region**: chọn **Singapore (ap-southeast-1)** để tốc độ về Việt Nam nhanh nhất.
   - Đặt tên Cluster (VD: `Cluster0`) rồi bấm **Create Deployment**.
3. Tạo tài khoản kết nối Database (**Database User**):
   - Nhập **Username** (VD: `giasuhoa`) và **Password** (nên tạo mật khẩu chữ + số, tránh ký tự đặc biệt như `@`, `#`, `/` để không phải mã hoá URL).
   - Bấm **Create Database User**.
4. Mở quyền truy cập mạng (**Network Access** — RẤT QUAN TRỌNG cho Render):
   - Ở menu bên trái chọn **Security -> Network Access**.
   - Bấm **+ Add IP Address** -> chọn **Allow Access from Anywhere** (`0.0.0.0/0`) -> **Confirm**.
   *(Vì Render dùng IP động thay đổi mỗi lần deploy nên bắt buộc phải mở `0.0.0.0/0`, dữ liệu vẫn được bảo vệ bằng Username + Password và TLS).*
5. Lấy chuỗi kết nối (`MONGODB_URI`):
   - Vào **Database -> Connect -> Drivers (Node.js)**.
   - Copy chuỗi có dạng:
     `mongodb+srv://giasuhoa:<db_password>@cluster0.xxxxx.mongodb.net/?retryWrites=true&w=majority`
   - Thay `<db_password>` bằng mật khẩu bạn vừa tạo và thêm tên database `/quanlylophoc` trước dấu `?`, thành:
     `mongodb+srv://giasuhoa:MatKhauCuaBan@cluster0.xxxxx.mongodb.net/quanlylophoc?retryWrites=true&w=majority`

---

## Phần 2: Đẩy mã nguồn lên GitHub

1. Tạo một repository **Private** (khuyến nghị chọn Private) trên https://github.com.
2. Tại thư mục dự án trên máy tính, kiểm tra kỹ file `.env` và `data/*.db` **không** được đưa lên GitHub (đã được chặn sẵn trong `.gitignore`).
3. Push code lên nhánh `main`:
   ```bash
   git init
   git add .
   git commit -m "Migrate to MongoDB Atlas and configure Render deploy"
   git branch -M main
   git remote add origin https://github.com/<tai-khoan-cua-ban>/<ten-repo>.git
   git push -u origin main
   ```

---

## Phần 3: Deploy lên Render

### Cách A: Tự động theo file `render.yaml` + `Dockerfile` (Khuyên dùng)
1. Đăng nhập https://dashboard.render.com (có thể dùng tài khoản GitHub).
2. Bấm **New + -> Blueprint**.
3. Chọn repository GitHub bạn vừa đẩy lên -> Render sẽ tự đọc file `render.yaml` và build bằng **Docker (`Dockerfile`)** (đã chọn sẵn Region **Singapore**, health check `/health`).
4. Khi Render hỏi điền các biến môi trường `sync: false`:
   - `MONGODB_URI`: dán chuỗi kết nối MongoDB Atlas từ Phần 1 (nhớ mã hoá ký tự đặc biệt trong mật khẩu nếu có, VD `@` -> `%40`).
   - `PUBLIC_BASE_URL`: điền luôn tên miền HTTPS bạn đã thuê (VD: `https://tenmiencuaban.com`, không có dấu `/` ở cuối) hoặc tạm để trống rồi cập nhật sau khi gắn domain.
5. Bấm **Apply** và chờ khoảng 1–2 phút để Render build Docker image và khởi chạy.

### Cách B: Tạo Web Service Docker thủ công
1. Bấm **New + -> Web Service** -> chọn repo GitHub.
2. Điền thông số:
   - **Region**: `Singapore`
   - **Language / Runtime**: `Docker` (Render tự dùng `Dockerfile` ở thư mục gốc)
   - **Instance Type**: `Free`
3. Vào mục **Environment Variables**, thêm 4 biến:
   - `NODE_ENV` = `production`
   - `SESSION_SECRET` = *(bấm Generate hoặc tự gõ một chuỗi ngẫu nhiên dài)*
   - `MONGODB_URI` = *(chuỗi kết nối MongoDB Atlas ở Phần 1)*
   - `PUBLIC_BASE_URL` = *(cập nhật sau bước này)*
4. Vào **Settings -> Health Check Path**: điền `/health`.

---

## Phần 4: Thiết lập tài khoản Gia sư lần đầu

1. Sau khi Render báo **Live**, bấm vào đường dẫn web Render cấp (dạng `https://quan-ly-lop-hoa.onrender.com`).
2. Sao chép đúng đường dẫn HTTPS đó (không có dấu `/` ở cuối) -> vào **Render -> Environment** dán vào biến `PUBLIC_BASE_URL` và bấm **Save Changes**.
   *(Biến này giúp link phiếu học phí `/p/...` trong tin nhắn Zalo và link đăng ký Google Calendar `.ics` hiển thị đúng tên miền online).*
3. Mở lại trang web: lần đầu hệ thống sẽ tự chuyển sang trang `/setup` để bạn **tạo tài khoản đăng nhập cho riêng mình**. Sau khi tạo xong, trang `/setup` sẽ tự động khoá vĩnh viễn.
4. Vào **Cài đặt hệ thống** (`/settings`) để điền tên lớp, SĐT, thông tin chuyển khoản ngân hàng (tự động hiện mã VietQR trên phiếu phụ huynh).
5. *(Tuỳ chọn)* Nếu muốn nạp sẵn 3 lớp kèm 1-1 mẫu lên MongoDB Atlas, mở **Render -> Shell** (trên gói trả phí) hoặc chạy từ máy cá nhân 1 lần với `.env` trỏ tới `MONGODB_URI` của Atlas:
   ```bash
   npm run seed
   ```

---

## Phần 5: Gắn tên miền riêng + SSL miễn phí (khi bạn mua domain)

1. Vào dịch vụ trên **Render -> Settings -> Custom Domains -> Add Custom Domain** (VD: `lophoa.tenmiencuaban.com` hoặc `tenmiencuaban.com`).
2. Vào trang quản trị DNS nơi bạn mua tên miền, thêm bản ghi **CNAME** (hoặc **A**) đúng như Render hướng dẫn.
3. Chờ vài phút để Render cấp chứng chỉ **SSL HTTPS miễn phí** tự động.
4. Cập nhật lại `PUBLIC_BASE_URL=https://tenmiencuaban.com` trong **Environment** của Render.

---

## Phần 6: Lưu ý vận hành gói Free của Render

- **Ngủ sau 15 phút không truy cập:** Gói Free của Render sẽ tạm nghỉ nếu 15 phút không có ai mở web; lần truy cập tiếp theo sẽ mất khoảng **20–40 giây** để server thức dậy. Dữ liệu trên MongoDB Atlas vẫn nguyên vẹn 100%.
- **Giữ web luôn thức (tuỳ chọn miễn phí):** Bạn có thể tạo tài khoản miễn phí trên https://uptimerobot.com và thêm một monitor HTTP GET kiểm tra đường dẫn `https://ten-app-cua-ban.onrender.com/health` mỗi 10 phút.
- **Sao lưu dữ liệu định kỳ:** Dù MongoDB Atlas đã rất an toàn, bạn vẫn có thể vào mục **Cài đặt hệ thống -> Tải bản sao lưu (.json)** bất cứ lúc nào để lưu 1 bản về máy tính cá nhân.
