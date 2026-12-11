#!/usr/bin/env node
/**
 * 把 startScreencast 产出的 JPEG 帧合成为视频（可选，需要 ffmpeg）。
 *
 * 用法：node scripts/frames-to-video.mjs <framesDir> [--fps 4] [--out out.mp4]
 * 没有 ffmpeg 时打印安装提示并以退出码 2 结束（不伪装成功）。
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
if (!dir) {
  console.error('用法：node scripts/frames-to-video.mjs <framesDir> [--fps 4] [--out out.mp4]');
  process.exit(2);
}
const fpsIdx = process.argv.indexOf('--fps');
const fps = fpsIdx >= 0 ? process.argv[fpsIdx + 1] : '4';
const outIdx = process.argv.indexOf('--out');
const out = outIdx >= 0 ? process.argv[outIdx + 1] : path.join(dir, 'video.mp4');

const frames = fs.readdirSync(dir).filter((f) => /^frame-\d+\.jpg$/.test(f)).sort();
if (frames.length === 0) {
  console.error('未找到 frame-*.jpg；录屏可能因窗口不可见而未产生帧');
  process.exit(2);
}

const probe = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
if (probe.status !== 0) {
  console.error('未找到 ffmpeg。帧已保留在：' + dir);
  console.error('安装 ffmpeg 后重跑本脚本，或直接用图片序列查看。');
  process.exit(2);
}

const args = ['-y', '-framerate', String(fps), '-i', path.join(dir, 'frame-%05d.jpg'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out];
const r = spawnSync('ffmpeg', args, { stdio: 'inherit' });
process.exit(r.status ?? 1);
