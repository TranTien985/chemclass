const http = require('node:http');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

process.env.SESSION_SECRET = 'test_secret_step10';
process.env.NODE_ENV = 'test';

const { startTestMongo, stopTestMongo } = require('./helpers/mongoTestHelper');
const app = require('../src/app');
const db = require('../src/config/db');
const { Exam, ExamSubmission } = db.models;
const examParserService = require('../src/services/examParserService');

let server;
let baseUrl;
let teacherCookie = '';
let studentCookie = '';

function mergeCookies(existing, resHeaders) {
  const setCookie = resHeaders['set-cookie'];
  if (!setCookie) return existing;
  const map = new Map();
  if (existing) {
    for (const part of existing.split('; ')) {
      const [k, v] = part.split('=');
      if (k) map.set(k, v);
    }
  }
  for (const raw of setCookie) {
    const pair = raw.split(';')[0];
    const [k, v] = pair.split('=');
    if (v === '') map.delete(k);
    else map.set(k, v);
  }
  return Array.from(map.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

function request(method, urlPath, bodyData = null, { role = 'teacher', json = false, headers: extra = {} } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { ...extra };
    const jar = role === 'teacher' ? teacherCookie : studentCookie;
    if (jar) headers['Cookie'] = jar;

    let payload = null;
    if (bodyData !== null) {
      if (json) {
        payload = JSON.stringify(bodyData);
        headers['Content-Type'] = 'application/json';
      } else {
        payload = new URLSearchParams(bodyData).toString();
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
      }
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request(`${baseUrl}${urlPath}`, { method, headers }, (res) => {
      if (role === 'teacher') teacherCookie = mergeCookies(teacherCookie, res.headers);
      else studentCookie = mergeCookies(studentCookie, res.headers);

      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8')
        });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function extractCsrf(html) {
  const m = html.match(/name="_csrf"\s+value="([^"]+)"/) || html.match(/const csrfToken = '([^']+)'/);
  return m ? m[1] : '';
}

before(async () => {
  await startTestMongo();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });

  const setupPage = await request('GET', '/setup');
  await request('POST', '/setup', {
    _csrf: extractCsrf(setupPage.body),
    display_name: 'Gia Sư Hoá',
    username: 'admin',
    password: 'password123',
    confirm_password: 'password123'
  });
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await stopTestMongo();
});

test('1. Bộ tách đề cơ bản nhận diện đúng *A/*B/*C/*D, Đúng/Sai (ghi Đúng / Sai) và Trả lời ngắn', () => {
  const sampleText = `
ĐỀ KIỂM TRA HOÁ HỌC 12
PHẦN I. Trắc nghiệm nhiều lựa chọn
Câu 1. Công thức của axit sunfuric là:
A. HCl
*B. H2SO4
C. HNO3
D. H3PO4

PHẦN II. Đúng / Sai
Câu 2. Cho các phát biểu sau về Este:
a) Este có nhóm chức -COO- Đúng
b) Tất cả este đều tan tốt trong nước - Sai
c) Phản ứng xà phòng hoá là phản ứng một chiều (Đúng)
d) Etyl axetat có mùi chuối chín Sai

PHẦN III. Trả lời ngắn
Câu 3. Phân tử khối của C2H5OH bằng bao nhiêu?
Đáp án: 46
  `;

  const parsed = examParserService.parseRawTextByRules(sampleText);
  assert.equal(parsed.title, 'ĐỀ KIỂM TRA HOÁ HỌC 12');
  assert.equal(parsed.questions.length, 3);

  assert.equal(parsed.questions[0].type, 'mcq');
  assert.equal(parsed.questions[0].correct_index, 1);
  assert.equal(parsed.questions[0].options[1], '$\\ce{H2SO4}$');
  assert.equal(parsed.questions[0].needs_review, false);

  assert.equal(parsed.questions[1].type, 'true_false');
  assert.equal(parsed.questions[1].statements.length, 4);
  assert.equal(parsed.questions[1].statements[0].is_true, true);
  assert.equal(parsed.questions[1].statements[0].text, 'Este có nhóm chức -COO-');
  assert.equal(parsed.questions[1].statements[1].is_true, false);
  assert.equal(parsed.questions[1].statements[1].text, 'Tất cả este đều tan tốt trong nước');
  assert.equal(parsed.questions[1].statements[2].is_true, true);
  assert.equal(parsed.questions[1].statements[3].is_true, false);
  assert.equal(parsed.questions[1].needs_review, false);

  assert.equal(parsed.questions[2].type, 'short_answer');
  assert.equal(parsed.questions[2].correct_answer, '46');
});

test('2. Luồng đầy đủ Đề thi (1 lần): tạo đề 3 dạng câu có LaTeX -> HS làm bài không lộ đáp án -> chấm điểm chuẩn THPT 2025 -> chặn làm lần 2', async () => {
  const newPage = await request('GET', '/exams/new');
  assert.equal(newPage.status, 200);
  const teacherCsrf = extractCsrf(newPage.body);

  const questions = [
    {
      type: 'mcq',
      content: 'Công thức phân tử của axit sunfuric là gì?',
      options: ['$\\text{HCl}$', '$\\text{H}_2\\text{SO}_4$', '$\\text{HNO}_3$', '$\\text{NaOH}$'],
      correct_index: 1,
      points: 2,
      explanation: 'Axit sunfuric có công thức $\\text{H}_2\\text{SO}_4$.'
    },
    {
      type: 'true_false',
      content: 'Xét các phát biểu về $\\text{CH}_3\\text{COOH}$:',
      statements: [
        { text: 'Làm quỳ tím hoá đỏ', is_true: true },
        { text: 'Phản ứng được với $\\text{NaOH}$', is_true: true },
        { text: 'Không phản ứng với $\\text{CaCO}_3$', is_true: false },
        { text: 'Là axit mạnh', is_true: false }
      ],
      points: 4
    },
    {
      type: 'short_answer',
      content: 'Tính khối lượng mol của $0{,}25$ mol $\\text{CaCO}_3$ (g):',
      correct_answer: '25|25.0',
      points: 4
    }
  ];

  const createRes = await request('POST', '/exams', {
    _csrf: teacherCsrf,
    title: 'Đề kiểm tra Hoá 12 — Chương 1',
    mode: 'exam',
    duration_minutes: '30',
    is_open: '1',
    questions_json: JSON.stringify(questions)
  });
  assert.equal(createRes.status, 302);
  assert.match(createRes.headers.location, /^\/exams\/[a-f0-9]{24}\/results$/);

  const examDoc = await Exam.findOne({ title: 'Đề kiểm tra Hoá 12 — Chương 1' }).lean();
  assert.ok(examDoc);
  const token = examDoc.share_token;

  // Học sinh mở link công khai KHÔNG cần đăng nhập
  const publicPage = await request('GET', `/t/${token}`, null, { role: 'student' });
  assert.equal(publicPage.status, 200);
  assert.match(publicPage.body, /Đề kiểm tra Hoá 12/);
  // Đáp án đúng KHÔNG ĐƯỢC LỘ xuống trang làm bài của học sinh
  assert.doesNotMatch(publicPage.body, /"correct_index"/);
  assert.doesNotMatch(publicPage.body, /"correct_answer"/);
  assert.doesNotMatch(publicPage.body, /"is_true"/);

  const studentCsrf = extractCsrf(publicPage.body);
  assert.ok(studentCsrf.length > 10);

  // Kiểm tra vào thi
  const checkRes = await request(
    'POST',
    `/t/${token}/check`,
    { student_name: 'Nguyễn Minh Anh', class_name: '12A1' },
    { role: 'student', json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': studentCsrf } }
  );
  assert.equal(checkRes.status, 200);
  assert.equal(JSON.parse(checkRes.body).ok, true);

  // Nộp bài:
  // Câu 1 (2đ): chọn đúng B (index 1) -> +2đ
  // Câu 2 (4đ): đúng 3/4 ý (t, t, f, t -> ý d sai) -> 50% của 4đ = +2đ
  // Câu 3 (4đ): nhập "25,0" (dấu phẩy) khớp "25" -> +4đ
  // Tổng = 8 / 10 điểm!
  const submitRes = await request(
    'POST',
    `/t/${token}/submit`,
    {
      student_name: 'Nguyễn Minh Anh',
      class_name: '12A1',
      started_at: new Date(Date.now() - 120000).toISOString(),
      tab_switches: 1,
      answers: {
        0: { selected_index: 1 },
        1: { tf_answers: [true, true, false, true] },
        2: { text_answer: '25,0' }
      }
    },
    { role: 'student', json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': studentCsrf } }
  );
  assert.equal(submitRes.status, 200);
  const subPayload = JSON.parse(submitRes.body);
  assert.equal(subPayload.ok, true);

  // Học sinh xem trang kết quả ngay sau khi nộp
  const resultPage = await request('GET', subPayload.resultUrl, null, { role: 'student' });
  assert.equal(resultPage.status, 200);
  assert.match(resultPage.body, /Nguyễn Minh Anh/);
  assert.match(resultPage.body, />\s*8\s*<span/);

  // Chế độ Đề thi: học sinh nộp lần 2 bị chặn (409)
  const retryRes = await request(
    'POST',
    `/t/${token}/submit`,
    {
      student_name: 'Nguyễn Minh Anh',
      class_name: '12A1',
      answers: { 0: { selected_index: 1 } }
    },
    { role: 'student', json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': studentCsrf } }
  );
  assert.equal(retryRes.status, 409);

  // Giáo viên xem bảng điểm, chi tiết bài làm và xuất CSV
  const resultsPage = await request('GET', `/exams/${examDoc._id}/results`);
  assert.equal(resultsPage.status, 200);
  assert.match(resultsPage.body, /Nguyễn Minh Anh/);
  assert.match(resultsPage.body, /12A1/);

  const detailPage = await request('GET', `/exams/${examDoc._id}/submissions/${subPayload.submissionId}`);
  assert.equal(detailPage.status, 200);
  assert.match(detailPage.body, /Axit sunfuric/);

  const csvRes = await request('GET', `/exams/${examDoc._id}/export`);
  assert.equal(csvRes.status, 200);
  assert.match(csvRes.headers['content-type'], /text\/csv/);
  assert.match(csvRes.body, /Nguyễn Minh Anh/);
});

test('3. Chế độ Đề ôn tập (practice) cho phép học sinh làm lại nhiều lần', async () => {
  const newPage = await request('GET', '/exams/new');
  const teacherCsrf = extractCsrf(newPage.body);

  await request('POST', '/exams', {
    _csrf: teacherCsrf,
    title: 'Đề ôn tập Hữu cơ',
    mode: 'practice',
    duration_minutes: '0',
    is_open: '1',
    questions_json: JSON.stringify([
      { type: 'mcq', content: 'Metan là:', options: ['CH4', 'C2H6', 'C2H4', 'C2H2'], correct_index: 0, points: 10 }
    ])
  });

  const practiceExam = await Exam.findOne({ title: 'Đề ôn tập Hữu cơ' }).lean();
  const token = practiceExam.share_token;

  const page = await request('GET', `/t/${token}`, null, { role: 'student' });
  const sCsrf = extractCsrf(page.body);

  const sub1 = await request(
    'POST',
    `/t/${token}/submit`,
    { student_name: 'Trần Bảo Nam', class_name: '11A2', answers: { 0: { selected_index: 1 } } },
    { role: 'student', json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': sCsrf } }
  );
  assert.equal(sub1.status, 200);

  // Làm lại lần 2 trong chế độ ôn tập -> thành công!
  const sub2 = await request(
    'POST',
    `/t/${token}/submit`,
    { student_name: 'Trần Bảo Nam', class_name: '11A2', answers: { 0: { selected_index: 0 } } },
    { role: 'student', json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': sCsrf } }
  );
  assert.equal(sub2.status, 200);

  const totalSubs = await ExamSubmission.countDocuments({ exam_id: practiceExam._id });
  assert.equal(totalSubs, 2);
});

test('4. Đồng bộ 2 chiều Raw Text & Cấu hình Online (mật khẩu + giới hạn lớp + ẩn điểm/đáp án + link gửi HS)', async () => {
  // Kiểm tra đồng bộ 2 chiều serializeQuestionsToText -> parseRawTextByRules (không còn nhãn NB/TH/VD/VDC)
  const rawTxt = examParserService.serializeQuestionsToText([
    { type: 'mcq', content: 'Kim loại nào dẫn điện tốt nhất?', options: ['Ag', 'Cu', 'Au', 'Al'], correct_index: 0, explanation: 'Bạc dẫn điện tốt nhất.' },
    { type: 'short_answer', content: 'Khối lượng mol của NaOH?', correct_answer: '40' }
  ]);
  assert.doesNotMatch(rawTxt, /\[NB\]|\[TH\]|\[VD\]|\[VDC\]/);
  const reparsed = examParserService.parseRawTextByRules(rawTxt);
  assert.equal(reparsed.questions.length, 2);
  assert.equal(reparsed.questions[0].correct_index, 0);
  assert.equal(reparsed.questions[1].correct_answer, '40');

  // Kiểm tra trang danh sách đề /exams gọn gàng, có nút Copy link & không còn Ngân hàng câu hỏi / PIN
  const listPage = await request('GET', '/exams');
  assert.equal(listPage.status, 200);
  assert.match(listPage.body, /Copy link/);
  assert.doesNotMatch(listPage.body, /Ngân hàng câu hỏi/);

  // Cấu hình Online cho đề đã tạo: đặt mật khẩu "hoa12", giới hạn lớp "12A1", ẩn điểm & đáp án
  const targetExam = await Exam.findOne({ title: 'Đề kiểm tra Hoá 12 — Chương 1' }).lean();
  assert.ok(targetExam);

  const cfgPage = await request('GET', `/exams/${targetExam._id}/config`);
  assert.equal(cfgPage.status, 200);
  const csrf = extractCsrf(cfgPage.body);

  const saveCfg = await request('POST', `/exams/${targetExam._id}/config`, {
    _csrf: csrf,
    title: targetExam.title,
    grade: '12',
    mode: 'exam',
    duration_minutes: '30',
    access_type: 'class',
    allowed_class: '12A1',
    exam_password: 'hoa12',
    anti_cheat: '1',
    max_attempts: '1',
    score_display: 'none',
    answer_display: 'none',
    pre_exam_notice: 'Không sử dụng tài liệu!',
    save_action: 'publish'
  });
  assert.equal(saveCfg.status, 302);

  // Mở trang làm bài công khai bằng link /t/:token
  const takePage = await request('GET', `/t/${targetExam.share_token}`, null, { role: 'student' });
  assert.equal(takePage.status, 200);
  assert.match(takePage.body, /Không sử dụng tài liệu!/);
  assert.match(takePage.body, /inp-exam-password/);
  const sCsrf = extractCsrf(takePage.body);

  // Sai mật khẩu -> 400
  const wrongPwd = await request(
    'POST',
    `/t/${targetExam.share_token}/check`,
    { student_name: 'Lê Văn A', class_name: '12A1', exam_password: 'sai' },
    { role: 'student', json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': sCsrf } }
  );
  assert.equal(wrongPwd.status, 400);

  // Sai lớp -> 400
  const wrongClass = await request(
    'POST',
    `/t/${targetExam.share_token}/check`,
    { student_name: 'Lê Văn A', class_name: '11B2', exam_password: 'hoa12' },
    { role: 'student', json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': sCsrf } }
  );
  assert.equal(wrongClass.status, 400);

  // Đúng mật khẩu & đúng lớp -> nộp bài thành công
  const subRes = await request(
    'POST',
    `/t/${targetExam.share_token}/submit`,
    { student_name: 'Lê Văn A', class_name: '12A1', exam_password: 'hoa12', answers: { 0: { selected_index: 1 } } },
    { role: 'student', json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': sCsrf } }
  );
  assert.equal(subRes.status, 200);
  const subJson = JSON.parse(subRes.body);

  // Ẩn điểm & đáp án theo cấu hình
  const hiddenResultPage = await request('GET', subJson.resultUrl, null, { role: 'student' });
  assert.equal(hiddenResultPage.status, 200);
  assert.match(hiddenResultPage.body, /Giáo viên sẽ công bố điểm số/);
  assert.match(hiddenResultPage.body, /Giáo viên đang ẩn đáp án chi tiết/);
});

test('5. Tự vá lỗi vỡ dòng chỉ số PDF (H\\n2\\nO\\n2, SO\\n2, Cl\\n2) và tự bọc LaTeX $\\ce{...}$ chuẩn xác', () => {
  const brokenPdfText = `
ĐÁP ÁN ĐỀ CƯƠNG ÔN TẬP CUỐI KÌ 1 - KHTN 8
Câu 1. Khối lượng H
2
O
2
 có trong 30 g dung dịch nồng độ 3% là
*A. 0,9 g.
B. 3 g.
C. 0,1 g.
D. 10 g.

Câu 2. Tỉ khối hơi của khí sulfur dioxide (SO
2
) so với khí chlorine (Cl
2
) là
A. 1,7.
B. 0,10.
C. 1,5.
*D. 0,9.

Câu 3. Phản ứng giữa Ca(OH)
2
 và HCl tạo muối và H₂O, ion Fe³⁺ và SO₄²⁻ (thể tích 10 cm3):
*A. CaCl2
B. NaOH
C. Fe2(SO4)3
D. KHTN 8
  `;

  const parsed = examParserService.parseRawTextByRules(brokenPdfText);
  assert.equal(parsed.questions.length, 3);

  assert.equal(
    parsed.questions[0].content,
    'Khối lượng $\\ce{H2O2}$ có trong 30 g dung dịch nồng độ 3% là'
  );
  assert.equal(parsed.questions[0].options[0], '0,9 g.');

  assert.equal(
    parsed.questions[1].content,
    'Tỉ khối hơi của khí sulfur dioxide ($\\ce{SO2}$) so với khí chlorine ($\\ce{Cl2}$) là'
  );

  assert.match(parsed.questions[2].content, /\$\\ce\{Ca\(OH\)2\}\$/);
  assert.match(parsed.questions[2].content, /\$\\ce\{HCl\}\$/);
  assert.match(parsed.questions[2].content, /\$\\ce\{H2O\}\$/);
  assert.match(parsed.questions[2].content, /\$\\ce\{Fe\^3\+\}\$/);
  assert.match(parsed.questions[2].content, /\$\\ce\{SO4\^2-\}\$/);
  assert.match(parsed.questions[2].content, /10 cm3/); // Không bọc nhầm đơn vị cm3
  assert.equal(parsed.questions[2].options[0], '$\\ce{CaCl2}$');
  assert.equal(parsed.questions[2].options[1], '$\\ce{NaOH}$');
  assert.equal(parsed.questions[2].options[2], '$\\ce{Fe2(SO4)3}$');
  assert.equal(parsed.questions[2].options[3], 'KHTN 8'); // Không bọc nhầm mã môn học
});

test('6. Tách đúng phần "II. Trắc nghiệm đúng sai" đánh số 1., 2. có bảng "Phát biểu Đáp án" và chân trang PDF', () => {
  const pdfWithTfSection = `
Câu 22. Trong sản xuất và đời sống, các phản ứng toả nhiệt không có ứng dụng nào?
A. Cung cấp năng lượng nhiệt.
B. Cung cấp năng lượng vận hành máy móc.
*C. Cung cấp năng lượng cho động cơ điện.
D. Cung cấp năng lượng dùng để đun nấu, sưởi ấm, thắp sáng,...
II. Trắc nghiệm đúng sai
1. Trong quá trình nấu ăn, người ta thường làm nóng dầu ăn trước khi cho thức ăn vào chiên. Hãy cho biết các nhận định sau đây là đúng hay sai.
Phát biểu Đáp án
a) Khi nhiệt độ tăng, các phân tử chuyển động nhanh hơn. Đúng
b) Nếu nhiệt độ dầu quá cao, thực phẩm có thể bị cháy nhanh hơn. Đúng
c) Dầu ăn có nhiệt độ sôi cao hơn nước nên phản ứng diễn ra nhanh hơn. Đúng
d) Hai phần thực phẩm chín với tốc độ như nhau. Sai
Đáp án Đề cương ôn tập cuối kì 1 - KHTN 8 (Hóa học) Page 4 of 6
2. Hãy cho biết các nhận định sau đây là đúng hay sai.
Phát biểu Đáp án
a) Khối lượng các chất tham gia nhỏ hơn khối lượng sản phẩm. Sai
b) Hệ số trong phương trình hóa học cho biết tỉ lệ số mol giữa các chất. Đúng
c) 2 mol H2 phản ứng vừa đủ với 1 mol O2. Đúng
d) Khi tăng nhiệt độ, tốc độ phản ứng thường giảm vì phân tử chuyển
động chậm hơn.
Sai
III. Tự luận
Câu 23. Cho một lượng mạt sắt dư vào 200 ml dung dịch HCl.
Đáp án: 22,4
  `;

  const parsed = examParserService.parseRawTextByRules(pdfWithTfSection);
  assert.equal(parsed.questions.length, 4);

  // Câu 22 (MCQ): Option D KHÔNG bị dính phần II. Trắc nghiệm đúng sai!
  assert.equal(parsed.questions[0].type, 'mcq');
  assert.equal(parsed.questions[0].correct_index, 2);
  assert.doesNotMatch(parsed.questions[0].options[3], /Trắc nghiệm đúng sai/);

  // Câu Đúng/Sai số 1
  assert.equal(parsed.questions[1].type, 'true_false');
  assert.doesNotMatch(parsed.questions[1].content, /Phát biểu Đáp án/);
  assert.deepEqual(
    parsed.questions[1].statements.map((s) => s.is_true),
    [true, true, true, false]
  );

  // Câu Đúng/Sai số 2 (không dính Page 4 of 6 và III. Tự luận)
  assert.equal(parsed.questions[2].type, 'true_false');
  assert.doesNotMatch(parsed.questions[2].content, /Page 4 of 6/);
  assert.deepEqual(
    parsed.questions[2].statements.map((s) => s.is_true),
    [false, true, true, false]
  );
  assert.doesNotMatch(parsed.questions[2].statements[3].text, /Sai|Tự luận/);

  // Câu 23 (Tự luận / Trả lời ngắn)
  assert.equal(parsed.questions[3].type, 'short_answer');
  assert.equal(parsed.questions[3].correct_answer, '22,4');
});

test('7. Chống gian lận đề thi: Demo nhiễu thời gian, Heartbeat > 5s tự nộp, không có nút liên hệ GV và GV cấp lại lượt giữ bài cũ', async () => {
  // 1. Trang Demo Giai đoạn 0 hiển thị tốt
  const demoRes = await request('GET', '/exams/anti-cheat-demo');
  assert.equal(demoRes.status, 200);
  assert.match(demoRes.body, /anti-cheat-canvas\.js/);
  assert.match(demoRes.body, /demo-question-canvas/);

  // 2. Tạo 1 đề thi độc lập để kiểm thử đầy đủ luồng chống gian lận
  const newExamPage = await request('GET', '/exams/new');
  const createRes = await request('POST', '/exams', {
    _csrf: extractCsrf(newExamPage.body),
    title: 'Đề thi Chống gian lận 5s',
    mode: 'exam',
    duration_minutes: '15',
    is_open: '1',
    questions_json: JSON.stringify([
      {
        type: 'mcq',
        content: 'Axit sunfuric có công thức là:',
        options: ['HCl', 'H2SO4', 'HNO3', 'NaOH'],
        correct_index: 1,
        points: 10
      }
    ])
  });
  assert.equal(createRes.status, 302);
  const examDoc = await Exam.findOne({ title: 'Đề thi Chống gian lận 5s' }).lean();
  assert.ok(examDoc);
  const token = examDoc.share_token;

  const publicPage = await request('GET', `/t/${token}`, null, { role: 'student' });
  assert.equal(publicPage.status, 200);
  assert.match(publicPage.body, /desktop-only-block/);
  assert.match(publicPage.body, /anti-cheat-overlay/);
  assert.match(publicPage.body, /anti-cheat-canvas\.js/);
  const studentCsrf = extractCsrf(publicPage.body);

  // 3. Học sinh mới bắt đầu thi -> nhận attemptToken
  const checkRes = await request(
    'POST',
    `/t/${token}/check`,
    { student_name: 'Phạm Văn B', class_name: '12A2' },
    { role: 'student', json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': studentCsrf } }
  );
  assert.equal(checkRes.status, 200);
  const checkData = JSON.parse(checkRes.body);
  assert.equal(checkData.ok, true);
  assert.ok(checkData.attemptToken, 'Phải trả về attemptToken cho phiên thi');

  // 4. Heartbeat lần 1: rời trang 3.2s (< 5s -> chưa tự nộp)
  const hb1 = await request(
    'POST',
    `/t/${token}/heartbeat`,
    {
      attempt_token: checkData.attemptToken,
      away_seconds: 3.2,
      tab_switches: 1,
      draft_answers: { 0: { selected_index: 1 } }
    },
    { role: 'student', json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': studentCsrf } }
  );
  assert.equal(hb1.status, 200);
  const hb1Data = JSON.parse(hb1.body);
  assert.equal(hb1Data.ok, true);
  assert.equal(hb1Data.awaySeconds, 3.2);
  assert.equal(hb1Data.shouldAutoSubmit, false);

  // 5. Heartbeat lần 2: client cố gửi gian lận away_seconds = 0 -> server vẫn giữ >= 3.2s; khi gửi 5.6s -> shouldAutoSubmit = true
  const hbCheat = await request(
    'POST',
    `/t/${token}/heartbeat`,
    { attempt_token: checkData.attemptToken, away_seconds: 0, tab_switches: 0 },
    { role: 'student', json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': studentCsrf } }
  );
  assert.equal(JSON.parse(hbCheat.body).awaySeconds, 3.2);

  const hb2 = await request(
    'POST',
    `/t/${token}/heartbeat`,
    {
      attempt_token: checkData.attemptToken,
      away_seconds: 5.6,
      tab_switches: 2,
      away_events: [
        { left_at: new Date(Date.now() - 6000).toISOString(), returned_at: new Date().toISOString(), duration_sec: 5.6, reason: 'Chuyển tab' }
      ]
    },
    { role: 'student', json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': studentCsrf } }
  );
  const hb2Data = JSON.parse(hb2.body);
  assert.equal(hb2Data.shouldAutoSubmit, true);

  // 6. Tự nộp bài do rời trang -> lưu đầy đủ away_seconds, away_events, auto_submitted_reason
  const autoSubRes = await request(
    'POST',
    `/t/${token}/submit`,
    {
      student_name: 'Phạm Văn B',
      class_name: '12A2',
      attempt_token: checkData.attemptToken,
      away_seconds: 5.6,
      tab_switches: 2,
      auto_submitted_reason: 'away_timeout',
      away_events: [
        { left_at: new Date(Date.now() - 6000).toISOString(), returned_at: new Date().toISOString(), duration_sec: 5.6, reason: 'Chuyển tab' }
      ],
      answers: { 0: { selected_index: 1 } }
    },
    { role: 'student', json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': studentCsrf } }
  );
  assert.equal(autoSubRes.status, 200);
  const autoSubPayload = JSON.parse(autoSubRes.body);
  assert.equal(autoSubPayload.ok, true);

  // 7. Trang kết quả học sinh hiển thị bình thường, KHÔNG có nút liên hệ giáo viên
  const studentResPage = await request('GET', autoSubPayload.resultUrl, null, { role: 'student' });
  assert.equal(studentResPage.status, 200);
  assert.match(studentResPage.body, /Phạm Văn B/);
  assert.doesNotMatch(studentResPage.body, /Nhắn giáo viên xin làm lại|Liên hệ giáo viên/);

  // 8. Trang kết quả giáo viên hiển thị nhãn "Tự nộp do rời trang" & nút "Cấp lại lượt"
  const teacherResults = await request('GET', `/exams/${examDoc._id}/results`);
  assert.equal(teacherResults.status, 200);
  assert.match(teacherResults.body, /Tự nộp do rời trang/);
  assert.match(teacherResults.body, /Cấp lại lượt/);
  const teacherCsrf = extractCsrf(teacherResults.body);

  // Học sinh bị chặn làm lần 2 trước khi giáo viên cấp lại lượt
  const blockedCheck = await request(
    'POST',
    `/t/${token}/check`,
    { student_name: 'Phạm Văn B', class_name: '12A2' },
    { role: 'student', json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': studentCsrf } }
  );
  assert.equal(JSON.parse(blockedCheck.body).alreadySubmitted, true);

  // 9. Giáo viên bấm "Cấp lại lượt" -> bài nộp cũ vẫn giữ nguyên làm bằng chứng VÀ học sinh được phép vào làm lại
  const regrantRes = await request(
    'POST',
    `/exams/${examDoc._id}/submissions/${autoSubPayload.submissionId}/regrant`,
    { _csrf: teacherCsrf }
  );
  assert.equal(regrantRes.status, 302);
  assert.ok(await ExamSubmission.findById(autoSubPayload.submissionId), 'Bài nộp cũ phải được giữ nguyên làm bằng chứng');

  const allowedCheck = await request(
    'POST',
    `/t/${token}/check`,
    { student_name: 'Phạm Văn B', class_name: '12A2' },
    { role: 'student', json: true, headers: { Accept: 'application/json', 'X-CSRF-Token': studentCsrf } }
  );
  assert.equal(JSON.parse(allowedCheck.body).ok, true);
});
