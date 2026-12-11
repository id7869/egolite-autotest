/**
 * 视觉基线（框架通用能力）。
 *
 * 纯逻辑层：只做「基线存取 + 像素差异计算」，不启动浏览器。
 * 截图由执行器通过 `page.screenshot({ clip })` 获取（PNG 原始字节）。
 *
 * PNG 解码/编码用零依赖实现（仅支持 8-bit RGB/RGBA、非隔行），
 * 不足以支持所有 PNG 时返回明确的 UNSUPPORTED 错误，不静默通过。
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export class VisualError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'VisualError';
    this.code = code;
    Object.assign(this, details);
  }
}

/* ------------------------------- PNG 编解码 ------------------------------- */

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 解码 PNG（8-bit RGB/RGBA，非隔行）→ { width, height, channels, data } */
export function decodePng(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new VisualError('PNG_INVALID', '不是合法的 PNG');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];

  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (bitDepth !== 8) throw new VisualError('PNG_UNSUPPORTED', `仅支持 8-bit PNG（实际 ${bitDepth}）`);
  if (interlace !== 0) throw new VisualError('PNG_UNSUPPORTED', '不支持隔行扫描 PNG');
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (channels === 0) throw new VisualError('PNG_UNSUPPORTED', `不支持的 PNG colorType=${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(height * stride);

  // 反滤波（PNG filter types 0-4）
  let pos = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[pos];
    pos += 1;
    const rowStart = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const rawByte = raw[pos + x];
      const a = x >= channels ? out[rowStart + x - channels] : 0;
      const b = y > 0 ? out[rowStart - stride + x] : 0;
      const c = x >= channels && y > 0 ? out[rowStart - stride + x - channels] : 0;
      let value;
      switch (filter) {
        case 0: value = rawByte; break;
        case 1: value = rawByte + a; break;
        case 2: value = rawByte + b; break;
        case 3: value = rawByte + Math.floor((a + b) / 2); break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          value = rawByte + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: throw new VisualError('PNG_UNSUPPORTED', `未知滤波类型 ${filter}`);
      }
      out[rowStart + x] = value & 0xff;
    }
    pos += stride;
  }

  return { width, height, channels, data: out };
}

/** 编码为 PNG（RGBA 或 RGB） */
export function encodePng({ width, height, channels, data }) {
  const stride = width * channels;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    data.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const colorType = channels === 4 ? 6 : 2;

  const chunk = (type, payload) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(payload.length);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, payload])) >>> 0);
    return Buffer.concat([len, typeBuf, payload, crcBuf]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/* ------------------------------- 差异计算 ------------------------------- */

/**
 * 比较两张 PNG。
 * @returns {{ width, height, diffPixels, diffRatio, maxChannelDelta, diffImage: Buffer|null }}
 */
export function comparePng(actualBuffer, baselineBuffer, options = {}) {
  const a = decodePng(actualBuffer);
  const b = decodePng(baselineBuffer);
  if (a.width !== b.width || a.height !== b.height) {
    throw new VisualError('VISUAL_SIZE_MISMATCH', `尺寸不同：实际 ${a.width}x${a.height}，基线 ${b.width}x${b.height}`, {
      actual: { width: a.width, height: a.height },
      baseline: { width: b.width, height: b.height },
    });
  }

  const threshold = Number(options.threshold ?? 0.1); // 单通道容差（0-1）
  const maxDelta = Math.round(threshold * 255);
  const total = a.width * a.height;
  let diffPixels = 0;
  let maxChannelDelta = 0;

  const outChannels = 4;
  const diffData = Buffer.alloc(total * outChannels);

  for (let i = 0; i < total; i += 1) {
    const ai = i * a.channels;
    const bi = i * b.channels;
    const dr = Math.abs(a.data[ai] - b.data[bi]);
    const dg = Math.abs(a.data[ai + 1] - b.data[bi + 1]);
    const db = Math.abs(a.data[ai + 2] - b.data[bi + 2]);
    const delta = Math.max(dr, dg, db);
    if (delta > maxChannelDelta) maxChannelDelta = delta;

    const oi = i * outChannels;
    if (delta > maxDelta) {
      diffPixels += 1;
      // 差异像素标红，其余半透明灰
      diffData[oi] = 255;
      diffData[oi + 1] = 0;
      diffData[oi + 2] = 0;
      diffData[oi + 3] = 255;
    } else {
      const gray = Math.round((a.data[ai] + a.data[ai + 1] + a.data[ai + 2]) / 3);
      diffData[oi] = gray;
      diffData[oi + 1] = gray;
      diffData[oi + 2] = gray;
      diffData[oi + 3] = 90;
    }
  }

  return {
    width: a.width,
    height: a.height,
    diffPixels,
    diffRatio: total === 0 ? 0 : diffPixels / total,
    maxChannelDelta,
    diffImage: diffPixels > 0 ? encodePng({ width: a.width, height: a.height, channels: 4, data: diffData }) : null,
  };
}

/* ------------------------------- 基线存取 ------------------------------- */

export function baselinePath(dir, name) {
  return path.join(dir, `${name.replace(/[^\w一-龥-]+/g, '-')}.png`);
}

export function readBaseline(file) {
  if (!fs.existsSync(file)) return null;
  return fs.readFileSync(file);
}

export function writeBaseline(file, buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buffer);
}

/**
 * 判定视觉断言结果。
 * @param {object} input { actual:Buffer, baseline:Buffer|null, update:boolean, maxDiffRatio:number, threshold:number }
 */
export function evaluateVisual(input) {
  const { actual, baseline, update = false, maxDiffRatio = 0, threshold = 0.1 } = input;
  if (!baseline) {
    return { status: update ? 'created' : 'missing', message: '基线不存在', diffRatio: null };
  }
  const diff = comparePng(actual, baseline, { threshold });
  const pass = diff.diffRatio <= maxDiffRatio;
  return {
    status: pass ? 'passed' : 'failed',
    message: pass
      ? `视觉一致（差异 ${(diff.diffRatio * 100).toFixed(3)}% ≤ ${(maxDiffRatio * 100).toFixed(3)}%）`
      : `视觉差异 ${(diff.diffRatio * 100).toFixed(3)}% > 允许 ${(maxDiffRatio * 100).toFixed(3)}%`,
    diffRatio: diff.diffRatio,
    diffPixels: diff.diffPixels,
    width: diff.width,
    height: diff.height,
    diffImage: diff.diffImage,
  };
}
