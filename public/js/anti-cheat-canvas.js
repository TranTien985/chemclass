/**
 * ChemClass Anti-Capture Canvas Engine
 * - Chuyển công thức LaTeX / Hoá học (\ce{...}) sang ký tự Unicode sắc nét (H₂SO₄, Fe²⁺, →, ⇌...)
 * - Vẽ câu hỏi lên Canvas (không để text DOM -> không bôi đen/copy/tiện ích AI đọc DOM)
 * - Chế độ 'temporal_noise': Nhiễu thời gian 2 khung hình bù nhau 60fps:
 *     + Mắt người cộng dồn (A + B)/2 -> thấy chữ rõ trên nền xám dịu
 *     + Ảnh chụp nhanh bằng điện thoại (1/60s–1/250s) hoặc PrintScreen chỉ bắt 1 khung -> nhiễu mạnh, AI/OCR khó đọc
 * - Chế độ 'watermark': Chữ nét + Watermark tên học sinh chéo toàn khung (không nhấp nháy)
 */
(function (global) {
  const SUB_MAP = {
    '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄',
    '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉',
    '+': '₊', '-': '₋', '(': '₍', ')': '₎', 'n': 'ₙ', 'x': 'ₓ'
  };
  const SUP_MAP = {
    '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴',
    '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
    '+': '⁺', '-': '⁻', '(': '⁽', ')': '⁾', 'n': 'ⁿ'
  };

  function toSub(str) {
    return String(str || '').replace(/[0-9+\-()nx]/g, (ch) => SUB_MAP[ch] || ch);
  }

  function toSup(str) {
    return String(str || '').replace(/[0-9+\-()n]/g, (ch) => SUP_MAP[ch] || ch);
  }

  function formatChemFormula(inner) {
    let s = String(inner || '').trim();
    s = s.replace(/<=>|<->|\\rightleftharpoons/g, ' ⇌ ');
    s = s.replace(/->|\\rightarrow|\\to/g, ' → ');
    s = s.replace(/\^\{([^}]+)\}/g, (_, g) => toSup(g));
    s = s.replace(/\^([0-9]*[+-]|[0-9]+)/g, (_, g) => toSup(g));
    s = s.replace(/_\{([^}]+)\}/g, (_, g) => toSub(g));
    s = s.replace(/([A-Za-z)\]])([0-9]+)/g, (_, pre, nums) => pre + toSub(nums));
    return s;
  }

  function formatMathForCanvas(rawText) {
    let s = String(rawText || '');
    // Xử lý $\ce{...}$ và \ce{...}
    s = s.replace(/\$?\s*\\ce\{([^{}]+)\}\s*\$?/g, (_, inner) => formatChemFormula(inner));
    // Xử lý \text{...} và \mathrm{...}
    s = s.replace(/\\(?:text|mathrm)\{([^{}]+)\}/g, '$1');
    // Xử lý chỉ số trên/dưới LaTeX
    s = s.replace(/_\{([^{}]+)\}/g, (_, g) => toSub(g));
    s = s.replace(/_([0-9n])/g, (_, g) => toSub(g));
    s = s.replace(/\^\{([^{}]+)\}/g, (_, g) => toSup(g));
    s = s.replace(/\^([0-9+-])/g, (_, g) => toSup(g));
    // Ký hiệu toán / hoá phổ biến
    s = s
      .replace(/\\rightleftharpoons/g, '⇌')
      .replace(/\\rightarrow|\\to/g, '→')
      .replace(/\\leftarrow/g, '←')
      .replace(/\\times|\\cdot/g, '×')
      .replace(/\\le|\\leq/g, '≤')
      .replace(/\\ge|\\geq/g, '≥')
      .replace(/\\neq/g, '≠')
      .replace(/\\approx/g, '≈')
      .replace(/\\Delta/g, 'Δ')
      .replace(/\\degree|\^\\circ/g, '°')
      .replace(/\{,\}/g, ',')
      .replace(/\$/g, '');
    return s;
  }

  function wrapLines(ctx, text, maxWidth) {
    const paragraphs = String(text || '').split(/\r?\n/);
    const lines = [];
    for (const para of paragraphs) {
      if (!para.trim()) {
        lines.push('');
        continue;
      }
      const words = para.split(/\s+/);
      let current = '';
      for (const word of words) {
        const candidate = current ? current + ' ' + word : word;
        if (ctx.measureText(candidate).width <= maxWidth) {
          current = candidate;
        } else {
          if (current) lines.push(current);
          current = word;
        }
      }
      if (current) lines.push(current);
    }
    return lines;
  }

  const STRENGTH_PRESETS = {
    1: { bgBase: 204, textBase: 46, amp: 48, cell: 3 },
    2: { bgBase: 174, textBase: 40, amp: 78, cell: 3 },
    3: { bgBase: 146, textBase: 36, amp: 104, cell: 2 }
  };

  /**
   * Khởi tạo trình vẽ đề bảo vệ trên phần tử <canvas>
   * Trả về controller { update(opts), destroy() }
   */
  function createProtectedCanvas(canvas, initialOpts) {
    const ctx = canvas.getContext('2d', { alpha: false });
    let opts = Object.assign(
      {
        text: '',
        watermarkText: '',
        mode: 'temporal_noise', // 'temporal_noise' | 'watermark' | 'off'
        strength: 2,
        fontSize: 17,
        lineHeight: 27,
        paddingX: 18,
        paddingY: 16,
        minHeight: 72
      },
      initialOpts || {}
    );

    let rafId = null;
    let destroyed = false;
    let frameIndex = 0;
    let cssWidth = 600;
    let cssHeight = 120;
    let maskData = null;
    let noiseSigns = null;
    let gridCols = 0;
    let gridRows = 0;
    let frameAImg = null;
    let frameBImg = null;

    function buildWatermarkOverlay(targetCtx, w, h) {
      if (!opts.watermarkText) return;
      targetCtx.save();
      targetCtx.font = '600 13px "Be Vietnam Pro", system-ui, sans-serif';
      targetCtx.fillStyle = opts.mode === 'temporal_noise'
        ? 'rgba(15, 23, 42, 0.14)'
        : 'rgba(2, 132, 199, 0.13)';
      targetCtx.translate(w / 2, h / 2);
      targetCtx.rotate(-0.28);
      const stepX = 230;
      const stepY = 72;
      for (let y = -h; y <= h; y += stepY) {
        for (let x = -w; x <= w; x += stepX) {
          targetCtx.fillText(opts.watermarkText, x, y);
        }
      }
      targetCtx.restore();
    }

    function regenerateNoisePair() {
      const preset = STRENGTH_PRESETS[opts.strength] || STRENGTH_PRESETS[2];
      const cell = preset.cell;
      const w = cssWidth;
      const h = cssHeight;

      gridCols = Math.ceil(w / cell);
      gridRows = Math.ceil(h / cell);
      noiseSigns = new Int8Array(gridCols * gridRows);
      for (let i = 0; i < noiseSigns.length; i++) {
        noiseSigns[i] = Math.random() < 0.5 ? 1 : -1;
      }

      frameAImg = ctx.createImageData(w, h);
      frameBImg = ctx.createImageData(w, h);
      const dA = frameAImg.data;
      const dB = frameBImg.data;
      const mask = maskData;

      for (let y = 0; y < h; y++) {
        const gy = (y / cell) | 0;
        const rowOff = y * w;
        const gRowOff = gy * gridCols;
        for (let x = 0; x < w; x++) {
          const pIdx = (rowOff + x) * 4;
          const alpha = mask[pIdx + 3] / 255; // 0 = nền, 1 = chữ
          const base = preset.bgBase * (1 - alpha) + preset.textBase * alpha;
          const sign = noiseSigns[gRowOff + ((x / cell) | 0)];
          const delta = sign * preset.amp;

          let vA = Math.round(base + delta);
          let vB = Math.round(base - delta);
          if (vA < 0) vA = 0; else if (vA > 255) vA = 255;
          if (vB < 0) vB = 0; else if (vB > 255) vB = 255;

          dA[pIdx] = vA;
          dA[pIdx + 1] = vA;
          dA[pIdx + 2] = vA;
          dA[pIdx + 3] = 255;

          dB[pIdx] = vB;
          dB[pIdx + 1] = vB;
          dB[pIdx + 2] = vB;
          dB[pIdx + 3] = 255;
        }
      }
    }

    function measureAndPrepare() {
      const parentWidth =
        (canvas.parentElement && canvas.parentElement.clientWidth) || 640;
      cssWidth = Math.max(280, Math.min(920, Math.floor(parentWidth)));

      const formatted = formatMathForCanvas(opts.text);
      const fontSpec = `600 ${opts.fontSize}px "Be Vietnam Pro", system-ui, -apple-system, sans-serif`;

      const temp = document.createElement('canvas');
      const tCtx = temp.getContext('2d');
      tCtx.font = fontSpec;
      const lines = wrapLines(tCtx, formatted, cssWidth - opts.paddingX * 2);

      cssHeight = Math.max(
        opts.minHeight,
        opts.paddingY * 2 + lines.length * opts.lineHeight
      );

      canvas.width = cssWidth;
      canvas.height = cssHeight;
      canvas.style.width = '100%';
      canvas.style.height = 'auto';
      canvas.style.display = 'block';

      if (opts.mode === 'temporal_noise') {
        temp.width = cssWidth;
        temp.height = cssHeight;
        tCtx.clearRect(0, 0, cssWidth, cssHeight);
        tCtx.font = fontSpec;
        tCtx.fillStyle = '#000000';
        tCtx.textBaseline = 'top';
        lines.forEach((line, idx) => {
          tCtx.fillText(line, opts.paddingX, opts.paddingY + idx * opts.lineHeight);
        });
        maskData = tCtx.getImageData(0, 0, cssWidth, cssHeight).data;
        regenerateNoisePair();
      } else {
        // Chế độ 'watermark' hoặc 'off'
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cssWidth, cssHeight);
        if (opts.mode === 'watermark') {
          buildWatermarkOverlay(ctx, cssWidth, cssHeight);
        }
        ctx.font = fontSpec;
        ctx.fillStyle = '#0f172a';
        ctx.textBaseline = 'top';
        lines.forEach((line, idx) => {
          ctx.fillText(line, opts.paddingX, opts.paddingY + idx * opts.lineHeight);
        });
      }
    }

    function loop() {
      if (destroyed) return;
      if (opts.mode !== 'temporal_noise') {
        rafId = null;
        return;
      }

      // Luôn phát đủ cặp (A -> B) rồi mới đổi mẫu nhiễu mới để mắt người luôn thấy chữ ổn định
      if (frameIndex > 0 && frameIndex % 24 === 0) {
        regenerateNoisePair();
      }

      const img = frameIndex % 2 === 0 ? frameAImg : frameBImg;
      if (img) {
        ctx.putImageData(img, 0, 0);
        buildWatermarkOverlay(ctx, cssWidth, cssHeight);
      }
      frameIndex++;
      rafId = global.requestAnimationFrame(loop);
    }

    function start() {
      if (rafId) {
        global.cancelAnimationFrame(rafId);
        rafId = null;
      }
      measureAndPrepare();
      if (opts.mode === 'temporal_noise') {
        frameIndex = 0;
        rafId = global.requestAnimationFrame(loop);
      }
    }

    start();

    return {
      update(nextOpts) {
        opts = Object.assign({}, opts, nextOpts || {});
        start();
      },
      destroy() {
        destroyed = true;
        if (rafId) {
          global.cancelAnimationFrame(rafId);
          rafId = null;
        }
      }
    };
  }

  global.ChemAntiCheatCanvas = {
    formatMathForCanvas,
    createProtectedCanvas
  };
})(window);
