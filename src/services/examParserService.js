const mammoth = require('mammoth');
const pdfParse = require('pdf-parse');
const { normalizeQuestions } = require('./examService');

const AZOTA_TEMPLATES = [
  {
    id: 'thpt-2025-full',
    name: 'Mẫu chuẩn Bộ GD&ĐT 2025 (3 Phần: TN + Đ/S + Trả lời ngắn)',
    badge: 'Hoá 12',
    text: `ĐỀ KIỂM TRA HOÁ HỌC 12 — CHUẨN BỘ GD&ĐT 2025

PHẦN I. Trắc nghiệm nhiều lựa chọn
Câu 1. Công thức phân tử của axit sunfuric là:
A. $\\text{HCl}$
*B. $\\text{H}_2\\text{SO}_4$
C. $\\text{HNO}_3$
D. $\\text{H}_3\\text{PO}_4$
Lời giải: Axit sunfuric có công thức phân tử là $\\text{H}_2\\text{SO}_4$.

Câu 2. Chất nào sau đây là este no, đơn chức, mạch hở?
*A. $\\text{CH}_3\\text{COOC}_2\\text{H}_5$
B. $\\text{CH}_3\\text{COOH}$
C. $\\text{C}_2\\text{H}_5\\text{OH}$
D. $\\text{CH}_2=\\text{CH}-\\text{COOCH}_3$

PHẦN II. Trắc nghiệm Đúng / Sai
Câu 3. Cho các phát biểu sau về phản ứng thuỷ phân este etyl axetat ($\\text{CH}_3\\text{COOC}_2\\text{H}_5$):
a) Phản ứng thuỷ phân trong môi trường axit là phản ứng thuận nghịch. Đúng
b) Phản ứng thuỷ phân trong dung dịch $\\text{NaOH}$ đun nóng tạo ra $\\text{CH}_3\\text{COONa}$ và $\\text{C}_2\\text{H}_5\\text{OH}$. Đúng
c) Etyl axetat tan vô hạn trong nước ở điều kiện thường. Sai
d) Phân tử khối của etyl axetat là $74$. Sai

PHẦN III. Trả lời ngắn
Câu 4. Cho $0{,}15$ mol $\\text{Fe}$ tác dụng hoàn toàn với dung dịch $\\text{HCl}$ dư. Thể tích khí $\\text{H}_2$ thu được ở đkc ($24{,}79\\text{ L/mol}$) bằng bao nhiêu lít? (Làm tròn 2 chữ số thập phân)
Đáp án: 3.72|3,72
Lời giải: $n_{\\text{H}_2} = n_{\\text{Fe}} = 0{,}15\\text{ mol} \\Rightarrow V = 0{,}15 \\times 24{,}79 = 3{,}7185 \\approx 3{,}72\\text{ L}$.`
  },
  {
    id: 'mcq-star-quick',
    name: 'Mẫu Trắc nghiệm nhanh (*A, *B, *C, *D)',
    badge: 'Nhanh',
    text: `ĐỀ ÔN TẬP NHANH HOÁ HỌC 10

Câu 1. Nguyên tử $\\text{Na}$ ($Z = 11$) có số electron ở lớp ngoài cùng là:
*A. 1
B. 2
C. 3
D. 8

Câu 2. Liên kết hoá học trong phân tử $\\text{NaCl}$ thuộc loại:
A. Liên kết cộng hoá trị không phân cực
*B. Liên kết ion
C. Liên kết hiđro
D. Liên kết kim loại`
  }
];

/**
 * Chuyển HTML từ mammoth sang văn bản có bảo toàn dấu **in đậm** quanh A./B./C./D. và giữ nguyên chỉ số sub/sup Hoá học
 */
function htmlToStructuredText(html) {
  return String(html || '')
    .replace(/<sub[^>]*>([\s\S]*?)<\/sub>/gi, (_, inner) => inner.replace(/<[^>]+>/g, '').trim())
    .replace(/<sup[^>]*>([\s\S]*?)<\/sup>/gi, (_, inner) => {
      const clean = inner.replace(/<[^>]+>/g, '').trim();
      if (/^[o°]$/.test(clean)) return '°';
      if (/^\d*[+-]$/.test(clean)) return `^${clean}`;
      return clean;
    })
    .replace(/<(?:strong|b)[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_, inner) => {
      const clean = inner.replace(/<[^>]+>/g, '').trim();
      if (/^[A-D][.)]/i.test(clean)) {
        return `**${clean}**`;
      }
      return clean;
    })
    .replace(/<u[^>]*>([\s\S]*?)<\/u>/gi, (_, inner) => {
      const clean = inner.replace(/<[^>]+>/g, '').trim();
      if (/^[A-D][.)]/i.test(clean)) {
        return `**${clean}**`;
      }
      return clean;
    })
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/td>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Bộ render trang PDF thông minh: ghép các chỉ số dưới/trên (subscript/superscript như H₂O₂, SO₂, Cl₂, Fe³⁺)
 * nằm lệch nhẹ trục Y về CÙNG MỘT DÒNG thay vì bị pdf-parse bẻ thành nhiều dòng rời rạc.
 */
function renderPdfPageSmart(pageData) {
  const renderOptions = {
    normalizeWhitespace: false,
    disableCombineTextItems: false
  };
  return pageData.getTextContent(renderOptions).then((textContent) => {
    const items = textContent.items || [];
    let text = '';
    let lineY = null;
    let lineFontSize = 11;
    let lastX = null;
    let lastWidth = 0;

    for (const item of items) {
      const str = String(item.str || '');
      if (!str) continue;

      const x = item.transform ? item.transform[4] : 0;
      const y = item.transform ? item.transform[5] : 0;
      const fontSize =
        (item.transform && (Math.abs(item.transform[3]) || Math.abs(item.transform[0]))) ||
        item.height ||
        11;
      const width = Number(item.width) || 0;

      if (lineY === null) {
        text += str;
        lineY = y;
        lineFontSize = fontSize;
      } else {
        const dy = Math.abs(y - lineY);
        const sameLineTolerance = Math.max(5.5, lineFontSize * 0.55);

        if (dy <= sameLineTolerance) {
          const isSmallScript = fontSize < lineFontSize * 0.82 && dy > 1.2;
          const gap = lastX !== null ? x - (lastX + lastWidth) : 0;
          const needsSpace =
            !isSmallScript &&
            gap > lineFontSize * 0.22 &&
            text.length > 0 &&
            !/[\s(\[{]$/.test(text) &&
            !/^[\s.,;:!?)\]}]/.test(str);

          if (needsSpace) text += ' ';

          // Nếu là chỉ số trên dạng ion (VD: 2+, 3+, 2-, +) nằm cao hơn baseline
          if (isSmallScript && y > lineY + 1.5 && /^\d*[+-]$/.test(str.trim())) {
            text += `^${str.trim()}`;
          } else {
            text += str;
          }

          if (fontSize >= lineFontSize * 0.85) {
            lineY = y;
            lineFontSize = fontSize;
          }
        } else {
          text += '\n' + str;
          lineY = y;
          lineFontSize = fontSize;
        }
      }

      lastX = x;
      lastWidth = width;
    }

    return text;
  });
}

/**
 * Vá các dòng bị vỡ chỉ số Hoá học do PDF cũ hoặc copy-paste (VD: "H\n2\nO\n2\n" -> "H2O2", "(SO\n2\n)" -> "(SO2)")
 */
function repairBrokenChemLines(rawText) {
  let text = String(rawText || '').replace(/\r\n?/g, '\n');

  // Chuyển chỉ số Unicode (₀-₉, ⁺, ⁻) sang dạng chuẩn trước khi xử lý
  const subMap = { '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9' };
  text = text.replace(/[₀-₉]/g, (ch) => subMap[ch] || ch);
  text = text.replace(/([A-Za-z0-9)\]])([²³⁴⁵⁶⁷⁸⁹]?[⁺⁻])/g, (_, base, sup) => {
    const supMap = { '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁺': '+', '⁻': '-' };
    return `${base}^${sup.replace(/[²³⁴⁵⁶⁷⁸⁹⁺⁻]/g, (c) => supMap[c] || c)}`;
  });

  // Lặp tối đa 6 lần để ghép chuỗi như H\n2\nO\n2 -> H2O2, Ca(OH)\n2 -> Ca(OH)2, (SO\n2\n) -> (SO2)
  for (let pass = 0; pass < 6; pass++) {
    const prev = text;
    // 1. Ký hiệu nguyên tố hoặc dấu ngoặc đóng theo sau bởi \n + chỉ số ngắn (1-2 chữ số hoặc ion)
    text = text.replace(/([A-Z][a-z]?|\))\s*\n\s*(\d{1,2}|\^?\d*[+-])(?=\s*\n|\s*[A-Z)\],.;:!?]|\s|$)/g, '$1$2');
    // 2. Công thức dang dở có số ở cuối dòng + \n + phần tử tiếp theo (VD: H2\nO2 -> H2O2), KHÔNG ghép nhầm nhãn đáp án A./B./C./D.
    text = text.replace(/([A-Z][a-z]?\d{1,2})\s*\n\s*(?![A-D][.)])([A-Z][a-z]?\d{0,2}(?=\s*\n|\s*[A-Z0-9)]|$)|\))/g, '$1$2');
    // 3. Ký hiệu nguyên tố kết thúc bằng số + \n + chữ thường tiếng Việt tiếp tục câu (VD: "H2O2\ncó trong" -> "H2O2 có trong")
    text = text.replace(/([A-Z][a-z]?\d{1,2}|\)\d{1,2})\s*\n\s*([a-zàáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ])/g, '$1 $2');
    // 4. Dấu mở ngoặc + công thức bị ngắt trước dấu đóng ngoặc: "(SO2\n)" -> "(SO2)"
    text = text.replace(/(\([A-Za-z0-9^+-]+)\s*\n\s*\)/g, '$1)');
    if (text === prev) break;
  }

  return text;
}

// Tập hợp ký hiệu nguyên tố Hoá học phổ biến (loại trừ các cặp dễ trùng đơn vị như Cm/cm3)
const CHEM_ELEMENTS = new Set([
  'H', 'He', 'Li', 'Be', 'B', 'C', 'N', 'O', 'F', 'Ne',
  'Na', 'Mg', 'Al', 'Si', 'P', 'S', 'Cl', 'Ar', 'K', 'Ca',
  'Sc', 'Ti', 'V', 'Cr', 'Mn', 'Fe', 'Co', 'Ni', 'Cu', 'Zn',
  'Ga', 'Ge', 'As', 'Se', 'Br', 'Kr', 'Rb', 'Sr', 'Y', 'Zr',
  'Nb', 'Mo', 'Ag', 'Cd', 'Sn', 'Sb', 'Te', 'I', 'Xe', 'Cs',
  'Ba', 'Pt', 'Au', 'Hg', 'Pb', 'Bi', 'Ra', 'U'
]);

const COMMON_NO_DIGIT_FORMULAS = new Set([
  'HCl', 'HBr', 'HI', 'HF', 'NaOH', 'KOH', 'LiOH',
  'NaCl', 'KCl', 'NaBr', 'KBr', 'NaI', 'KI', 'NaF', 'KF',
  'AgCl', 'AgBr', 'AgI', 'CuO', 'CaO', 'MgO', 'FeO', 'ZnO', 'BaO', 'PbO', 'HgO', 'Ag2O',
  'FeS', 'CuS', 'ZnS', 'PbS', 'AgS', 'NaH', 'CaH', 'CO', 'NO'
]);

function isValidChemFormulaToken(token) {
  if (!token || token.length < 2) return false;
  // Loại trừ các mã lớp/đơn vị/từ khoá
  if (/^(?:KHTN|THPT|THCS|TH|VD|VDC|NB|PH|ADN|ARN|ATP|DNA|RNA|pH|mL|dL|cm3|dm3|mm3)$/i.test(token)) {
    return false;
  }
  if (/^\d+[A-Z]\d*$/.test(token)) return false; // VD: 12A1, 10A2

  // Loại trừ các ion hoá trị 1 không tồn tại (VD: "Zn+" trong "Zn+ 2HCl" do thiếu dấu cách trước dấu +)
  if (/^(?:Zn|Fe|Mg|Ca|Al|Ba|Pb)\+$/.test(token)) return false;

  // Kiểm tra công thức không có số nhưng nằm trong danh sách chuẩn (HCl, NaOH, NaCl, CuO...)
  if (COMMON_NO_DIGIT_FORMULAS.has(token)) return true;

  // Tách ion ở cuối (VD: ^2+, ^3+, ^-, Fe2+, SO42-)
  const body = token.replace(/\^?\d*[+-]$/, '');
  const hasCharge = body !== token;
  const hasDigit = /\d/.test(body);

  // Phải có ít nhất 1 chữ số hoặc điện tích (trừ danh sách 2 nguyên tố phổ biến ở trên)
  if (!hasDigit && !hasCharge) return false;

  // Parse toàn bộ các phần tử trong body: nguyên tố + số lượng + ngoặc + dấu chấm ngậm nước (.5H2O)
  let rest = body;
  let elementCount = 0;
  let parenDepth = 0;
  const tokenRegex = /^([A-Z][a-z]?|\d+|[().·•-])/;

  while (rest.length > 0) {
    const m = rest.match(tokenRegex);
    if (!m) return false;
    const part = m[1];
    if (/^[A-Z]/.test(part)) {
      if (!CHEM_ELEMENTS.has(part)) return false;
      elementCount++;
    } else if (part === '(') {
      parenDepth++;
    } else if (part === ')') {
      parenDepth--;
      if (parenDepth < 0) return false;
    }
    rest = rest.slice(part.length);
  }

  if (parenDepth !== 0 || elementCount === 0) return false;
  return true;
}

/**
 * Tự động nhận diện công thức Hoá học & ion trong đoạn văn bản thường và bọc bằng LaTeX $\ce{...}$
 * (Không đụng vào các đoạn đã bọc sẵn $...$ hoặc $$...$$)
 */
function autoConvertChemToLatex(text) {
  const input = String(text || '');
  if (!input) return input;

  // Tách giữ nguyên các đoạn đã là LaTeX ($...$ hoặc $$...$$)
  const segments = input.split(/(\$\$[\s\S]*?\$\$|\$[^$\n]+?\$)/g);

  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg; // Đã là LaTeX

      // Bọc các công thức Hoá học đứng độc lập (hoặc trong ngoặc đơn), không phá nhóm chức hữu cơ như -COO-
      return seg.replace(
        /(?<![A-Za-z0-9À-ỹ\\$-])([A-Z][A-Za-z0-9()·•.-]*(?:\^?\d*[+-])?)(?![A-Za-z0-9À-ỹ])/g,
        (match, candidate) => {
          // Bỏ dấu chấm câu ở cuối (VD: "H2SO4." -> "H2SO4" + ".")
          let trailing = '';
          let core = candidate;
          while (/[.,;:!?-]$/.test(core) && !/[+-]$/.test(core)) {
            trailing = core.slice(-1) + trailing;
            core = core.slice(0, -1);
          }
          // Cân bằng ngoặc đóng thừa ở cuối: "(SO2)" -> core="SO2"
          while (core.endsWith(')') && (core.match(/\(/g) || []).length < (core.match(/\)/g) || []).length) {
            trailing = ')' + trailing;
            core = core.slice(0, -1);
          }

          if (!isValidChemFormulaToken(core)) {
            return match;
          }

          // Chuẩn hoá ion cho mhchem: "SO42-" -> "SO4^2-", "Fe3+" -> "Fe^3+" (không thêm ^ nếu đã có sẵn ^)
          let ceExpr = core.includes('^')
            ? core
            : core.replace(/(\d+|[A-Za-z)])(\d?[+-])$/, '$1^$2');
          // Chuẩn hoá dấu ngậm nước "." -> "*" cho mhchem (\ce{CuSO4.5H2O} vẫn chạy nhưng chuẩn hoá khoảng trắng)
          ceExpr = ceExpr.replace(/[·•]/g, '.');

          return `$\\ce{${ceExpr}}$${trailing}`;
        }
      );
    })
    .join('');
}

function guessDifficulty(content) {
  const lower = String(content || '').toLowerCase();
  if (/hỗn hợp|điện phân|đốt cháy hoàn toàn|vận dụng cao|biện luận/.test(lower)) return 'VD';
  if (/tính|thể tích|khối lượng|nồng độ|bao nhiêu/.test(lower)) return 'TH';
  return 'NB';
}

/**
 * Bộ tách đề thông minh theo quy tắc (chuẩn Azota 3 phần: Phần I, II, III + [NB/TH/VD/VDC] + *A / **A.** / Đúng-Sai / Lời giải)
 */
function parseRawTextByRules(rawText) {
  let text = repairBrokenChemLines(rawText)
    .replace(/\n\s*-{2,}\s*HẾT\s*-{2,}[\s\S]*$/i, '')
    // Bỏ chân trang PDF (VD: "Đáp án Đề cương... Page 4 of 6" hoặc "Trang 4/6")
    .replace(/(?:^|\n)[^\n]*?\b(?:Page\s+\d+\s+of\s+\d+|Trang\s+\d+\s*\/\s*\d+)[^\n]*(?=\n|$)/gi, '\n')
    .trim();

  if (!text) {
    return { title: '', questions: [] };
  }

  // Chuẩn hoá các tiêu đề phần kiểu "II. Trắc nghiệm đúng sai" / "III. Tự luận" thành dòng riêng rõ ràng
  text = text.replace(
    /(?:^|\n)\s*((?:PHẦN\s+)?[IVX]+\.\s*(?:Trắc\s+nghiệm[^\n]*|Đúng\s*\/?\s*sai[^\n]*|Trả\s+lời\s+ngắn[^\n]*|Tự\s+luận[^\n]*))/gi,
    '\n$1\n'
  );

  // Trong phần Đúng/Sai (hoặc khi đề đánh số "1. ..." / "2. ..." thay vì "Câu 1."),
  // chuyển các dòng mở đầu "1. <Nội dung dài...>" theo sau có ý a) b) c) d) thành "Câu 1. ..."
  text = text.replace(
    /(?:^|\n)\s*(\d{1,2})\.\s+(?=[A-ZÀ-Ỹ][^\n]{12,}(?:\n[\s\S]{0,600}?\ba\)))/g,
    '\nCâu $1. '
  );

  let mainText = text;
  const answerKeyMap = new Map();
  const ansSectionMatch = text.match(
    /\n\s*(?:BẢNG\s+ĐÁP\s+ÁN|ĐÁP\s+ÁN(?:\s+ĐỀ\s+THI|\s+CHI\s+TIẾT)?)\s*:?\s*\n([\s\S]+)$/i
  );
  if (ansSectionMatch) {
    mainText = text.slice(0, ansSectionMatch.index);
    const ansBody = ansSectionMatch[1];
    const pairRegex = /(?:Câu\s*)?(\d+)\s*[.:)\-\s]\s*([A-D])\b/gi;
    let m;
    while ((m = pairRegex.exec(ansBody)) !== null) {
      answerKeyMap.set(Number(m[1]), m[2].toUpperCase().charCodeAt(0) - 65);
    }
  }

  const questionRegex = /(?:^|\n)\s*(?:\[\s*)?(?:Câu|Bài)\s+(\d+)\s*(?:\]\s*)?[.:]?\s*/gi;
  const matches = [];
  let match;
  while ((match = questionRegex.exec(mainText)) !== null) {
    matches.push({
      num: Number(match[1]),
      start: match.index,
      contentStart: match.index + match[0].length
    });
  }

  let title = '';
  if (matches.length > 0) {
    const headerLines = mainText
      .slice(0, matches[0].start)
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 3 && !/^PHẦN\s+[IVX]+/i.test(l));
    if (headerLines.length > 0) {
      title = headerLines[0].slice(0, 120);
    }
  }

  const questions = [];

  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const nextStart = i + 1 < matches.length ? matches[i + 1].start : mainText.length;
    let block = mainText.slice(cur.contentStart, nextStart).trim();
    if (!block) continue;

    // Bỏ tiêu đề PHẦN II / II. Trắc nghiệm đúng sai / III. Tự luận dính ở cuối block & bỏ nhãn điểm (0,25đ) đầu câu
    block = block
      .replace(/\n\s*(?:PHẦN\s+[IVX]+|[IVX]+\.\s*(?:Trắc\s+nghiệm|Đúng\s*\/?\s*sai|Trả\s+lời\s+ngắn|Tự\s+luận))[\s\S]*$/i, '')
      .replace(/^\(\s*\d+(?:[.,]\d+)?\s*(?:đ|điểm)\s*\)\s*/i, '')
      .trim();

    // Tách mức độ [NB] / [TH] / [VD] / [VDC]
    let difficulty = null;
    const diffMatch = block.match(/^\[\s*(NB|TH|VD|VDC)\s*\]\s*/i);
    if (diffMatch) {
      difficulty = diffMatch[1].toUpperCase();
      block = block.slice(diffMatch[0].length).trim();
    }

    // Tách Lời giải / Giải thích / HD: ở cuối block
    let explanation = '';
    const explMatch = block.match(/\n\s*(?:Lời\s*giải|Giải\s*thích|Hướng\s*dẫn|HD)\s*:\s*([\s\S]+)$/i);
    if (explMatch) {
      explanation = explMatch[1].trim();
      block = block.slice(0, explMatch.index).trim();
    }

    // Tách dòng "Đáp án: X" riêng trong câu (nếu có)
    let inlineMcqAns = -1;
    const inlineMcqMatch = block.match(/\n\s*Đáp\s*án\s*:\s*([A-D])\s*$/i);
    if (inlineMcqMatch) {
      inlineMcqAns = inlineMcqMatch[1].toUpperCase().charCodeAt(0) - 65;
      block = block.slice(0, inlineMcqMatch.index).trim();
    }

    // 1. Trắc nghiệm 4 đáp án (hỗ trợ *A., **A.**, A.)
    const mcqMatch = block.match(
      /([\s\S]*?)(?:^|\n|\s)(\*\*|\*)?A[.)](?:\*\*)?\s*([\s\S]*?)(?:^|\n|\s)(\*\*|\*)?B[.)](?:\*\*)?\s*([\s\S]*?)(?:^|\n|\s)(\*\*|\*)?C[.)](?:\*\*)?\s*([\s\S]*?)(?:^|\n|\s)(\*\*|\*)?D[.)](?:\*\*)?\s*([\s\S]*)$/
    );

    if (mcqMatch) {
      const content = mcqMatch[1].trim();
      const markers = [mcqMatch[2], mcqMatch[4], mcqMatch[6], mcqMatch[8]];
      const rawOpts = [mcqMatch[3], mcqMatch[5], mcqMatch[7], mcqMatch[9]].map((s) =>
        s.replace(/\*\*/g, '').trim()
      );

      let correctIdx = inlineMcqAns >= 0 ? inlineMcqAns : answerKeyMap.has(cur.num) ? answerKeyMap.get(cur.num) : -1;

      const starIdx = markers.findIndex((mk) => mk === '*');
      if (starIdx >= 0) {
        correctIdx = starIdx;
      } else if (correctIdx < 0) {
        const boldIndices = markers
          .map((mk, idxM) => (mk === '**' ? idxM : -1))
          .filter((idxM) => idxM >= 0);
        if (boldIndices.length === 1) {
          correctIdx = boldIndices[0];
        }
      }

      const options = rawOpts.map((opt, oIdx) => {
        if (opt.startsWith('*')) {
          correctIdx = oIdx;
          return opt.slice(1).trim();
        }
        return opt;
      });

      questions.push({
        type: 'mcq',
        difficulty: difficulty || guessDifficulty(content),
        content,
        options,
        correct_index: correctIdx >= 0 ? correctIdx : 0,
        explanation,
        points: 0.25,
        needs_review: correctIdx < 0
      });
      continue;
    }

    // 2. Đúng / Sai 4 ý a) b) c) d) (hỗ trợ cả dạng bảng "Phát biểu | Đáp án" và nhiều dòng)
    const tfMatch = block.match(
      /([\s\S]*?)(?:^|\n|\s)(\*?)a[.)]\s*([\s\S]*?)(?:^|\n|\s)(\*?)b[.)]\s*([\s\S]*?)(?:^|\n|\s)(\*?)c[.)]\s*([\s\S]*?)(?:^|\n|\s)(\*?)d[.)]\s*([\s\S]*)$/
    );

    if (tfMatch) {
      const content = tfMatch[1]
        .replace(/(?:^|\n|\s)Phát\s+biểu\s+Đáp\s+án\s*$/i, '')
        .trim();
      const tfStars = [tfMatch[2], tfMatch[4], tfMatch[6], tfMatch[8]];
      const rawStmts = [tfMatch[3], tfMatch[5], tfMatch[7], tfMatch[9]];
      let detectedCount = 0;

      const trailingTrueRegex = /(?:\(\s*Đ(?:úng)?\s*\)|\[\s*Đ(?:úng)?\s*\]|(?:[-–—:→=>]|\s)+\s*Đúng)\.?\s*$/i;
      const trailingFalseRegex = /(?:\(\s*S(?:ai)?\s*\)|\[\s*S(?:ai)?\s*\]|(?:[-–—:→=>]|\s)+\s*Sai)\.?\s*$/i;
      const trailingStripRegex =
        /(?:\s*\(\s*(?:Đ(?:úng)?|S(?:ai)?)\s*\)|\s*\[\s*(?:Đ(?:úng)?|S(?:ai)?)\s*\]|\s+[-–—:→=>]\s*(?:Đúng|Sai)|\s+(?:Đúng|Sai))\.?\s*$/i;

      const statements = rawStmts.map((s, sIdx) => {
        const trimmed = s.trim();
        let isTrue = false;

        if (tfStars[sIdx] === '*') {
          isTrue = true;
          detectedCount++;
        } else if (trailingTrueRegex.test(trimmed)) {
          isTrue = true;
          detectedCount++;
        } else if (trailingFalseRegex.test(trimmed)) {
          isTrue = false;
          detectedCount++;
        }

        return {
          text: trimmed.replace(trailingStripRegex, '').trim(),
          is_true: isTrue
        };
      });

      questions.push({
        type: 'true_false',
        difficulty: difficulty || 'VD',
        content,
        statements,
        explanation,
        points: 1.0,
        needs_review: detectedCount === 0
      });
      continue;
    }

    // 3. Câu trả lời ngắn
    let shortContent = block;
    let correctAns = '';
    const inlineAns = block.match(/\n\s*(?:Đáp\s*án|Đáp\s*số|Kết\s*quả)\s*:\s*(.+)$/i);
    if (inlineAns) {
      shortContent = block.slice(0, inlineAns.index).trim();
      correctAns = inlineAns[1].trim();
    }

    questions.push({
      type: 'short_answer',
      difficulty: difficulty || 'VD',
      content: shortContent,
      correct_answer: correctAns,
      explanation,
      points: 0.5,
      needs_review: !correctAns
    });
  }

  const normalizedQuestions = normalizeQuestions(questions).map((q) => ({
    ...q,
    content: autoConvertChemToLatex(q.content),
    explanation: autoConvertChemToLatex(q.explanation),
    options: (q.options || []).map((o) => autoConvertChemToLatex(o)),
    statements: (q.statements || []).map((st) => ({
      ...st,
      text: autoConvertChemToLatex(st.text)
    }))
  }));

  return {
    title,
    questions: normalizedQuestions
  };
}

/**
 * Đồng bộ ngược 2 chiều: chuyển mảng câu hỏi thành văn bản chuẩn Azota chia theo Phần I / II / III
 */
function serializeQuestionsToText(questions = []) {
  const parts = { mcq: [], true_false: [], short_answer: [] };
  questions.forEach((q) => {
    if (q.type === 'true_false') parts.true_false.push(q);
    else if (q.type === 'short_answer') parts.short_answer.push(q);
    else parts.mcq.push(q);
  });

  const lines = [];
  let qNum = 1;
  const labels = ['A', 'B', 'C', 'D', 'E', 'F'];
  const tfLabels = ['a', 'b', 'c', 'd', 'e', 'f'];

  if (parts.mcq.length > 0) {
    lines.push('PHẦN I. Trắc nghiệm nhiều lựa chọn');
    parts.mcq.forEach((q) => {
      lines.push(`Câu ${qNum++}. ${q.content || ''}`);
      (q.options || []).forEach((opt, i) => {
        const prefix = Number(q.correct_index) === i ? `*${labels[i]}.` : `${labels[i]}.`;
        lines.push(`${prefix} ${opt || ''}`);
      });
      if (q.explanation) lines.push(`Lời giải: ${q.explanation}`);
      lines.push('');
    });
  }

  if (parts.true_false.length > 0) {
    lines.push('PHẦN II. Trắc nghiệm Đúng / Sai');
    parts.true_false.forEach((q) => {
      lines.push(`Câu ${qNum++}. ${q.content || ''}`);
      (q.statements || []).forEach((st, i) => {
        lines.push(`${tfLabels[i]}) ${st.text || ''} ${st.is_true ? 'Đúng' : 'Sai'}`);
      });
      if (q.explanation) lines.push(`Lời giải: ${q.explanation}`);
      lines.push('');
    });
  }

  if (parts.short_answer.length > 0) {
    lines.push('PHẦN III. Trả lời ngắn');
    parts.short_answer.forEach((q) => {
      lines.push(`Câu ${qNum++}. ${q.content || ''}`);
      if (q.correct_answer) lines.push(`Đáp án: ${q.correct_answer}`);
      if (q.explanation) lines.push(`Lời giải: ${q.explanation}`);
      lines.push('');
    });
  }

  return lines.join('\n').trim();
}

async function parseFileLocally({ buffer, ext }) {
  let rawText = '';
  if (ext === '.docx') {
    const htmlRes = await mammoth.convertToHtml({ buffer });
    rawText = htmlToStructuredText(htmlRes.value || '');
    if (!rawText) {
      const txtRes = await mammoth.extractRawText({ buffer });
      rawText = txtRes.value || '';
    }
  } else if (ext === '.pdf') {
    const res = await pdfParse(buffer, { pagerender: renderPdfPageSmart });
    rawText = res.text || '';
  } else if (ext === '.txt' || ext === '.md') {
    rawText = buffer.toString('utf8');
  }
  return parseRawTextByRules(rawText);
}

async function parseExamFile({ buffer, originalname }) {
  const nameLower = String(originalname || '').toLowerCase();
  if (nameLower.endsWith('.doc') && !nameLower.endsWith('.docx')) {
    throw new Error('File .doc cũ chưa được hỗ trợ trực tiếp. Vui lòng mở bằng Word rồi chọn "Save As -> .docx hoặc .pdf".');
  }
  const ext = nameLower.endsWith('.pdf')
    ? '.pdf'
    : nameLower.endsWith('.docx')
      ? '.docx'
      : nameLower.endsWith('.txt')
        ? '.txt'
        : nameLower.endsWith('.md')
          ? '.md'
          : '';

  if (!ext) {
    throw new Error('Chỉ hỗ trợ file Word (.docx), PDF (.pdf), hoặc văn bản (.txt, .md).');
  }

  const localRes = await parseFileLocally({ buffer, ext });
  return {
    ...localRes,
    method: 'rule_based',
    warning: null
  };
}

module.exports = {
  AZOTA_TEMPLATES,
  repairBrokenChemLines,
  autoConvertChemToLatex,
  parseRawTextByRules,
  serializeQuestionsToText,
  parseExamFile
};
