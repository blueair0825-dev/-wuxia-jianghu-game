/* ============================================================
   武俠自由江湖 — 人物美術管線
   ------------------------------------------------------------
   用法：  npm run art:build        （或 node art/build.mjs）
   可加參數：  node art/build.mjs --theme lh     只處理某個風格
               node art/build.mjs --no-embed     只產生圖檔，不改 index.html

   輸入（二選一，依檔名 <角色>_<風格>）：
     art/raw/<key>_<theme>_raw.png   AI 生的白底原圖 → 自動去背、裁切、對位
     art/src/<key>_<theme>.png       已去背的透明 PNG → 只做裁切、對位
   輸出：
     art/src/<key>_<theme>.png       統一規格：512×768 透明底、人物高 676px、腳底 y=724
     art/dist/<key>_<theme>.webp     427×640、q82 → 內嵌回 index.html 的 SPR 區塊
   ============================================================ */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ART = path.join(ROOT, "art");
const RAW = path.join(ART, "raw");
const SRC = path.join(ART, "src");
const DIST = path.join(ART, "dist");
const HTML = path.join(ROOT, "index.html");

/* 統一畫布規格：512×768（2:3），人物高佔 88%，腳底基線 y=724，左右最多 488 寬 */
const SPEC = { w: 512, h: 768, charH: 676, baseline: 724, maxW: 488, outH: 560 };

const args = process.argv.slice(2);
const onlyTheme = args.includes("--theme") ? args[args.indexOf("--theme") + 1] : null;
const noEmbed = args.includes("--no-embed");

const log = (...a) => console.log(...a);
const kb = n => (n / 1024).toFixed(1) + "KB";

/* ---------- 1. 去背（從四邊洪水填充 + 邊緣柔化） ---------- */
function median(arr) { arr.sort((a, b) => a - b); return arr[arr.length >> 1]; }

function estimateBg(data, w, h) {
  const rs = [], gs = [], bs = [];
  const push = (x, y) => { const i = (y * w + x) * 4; rs.push(data[i]); gs.push(data[i + 1]); bs.push(data[i + 2]); };
  for (let x = 0; x < w; x += 3) { push(x, 1); push(x, h - 2); }
  for (let y = 0; y < h; y += 3) { push(1, y); push(w - 2, y); }
  return [median(rs), median(gs), median(bs)];
}

function cutout(img) {
  const { data, w, h } = img;
  const bg = estimateBg(data, w, h);
  const TOL = 30;      // 與底色的 L1 距離 ≤ 30 視為底色
  const CHROMA = 16;   // 底色必須是低彩度（保護米白、淡青等衣服顏色）

  const isBg = (i) => {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const d = Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]);
    if (d > TOL) return false;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    return mx - mn <= CHROMA;
  };

  const mask = new Uint8Array(w * h);
  const stack = [];
  const seed = (x, y) => {
    const p = y * w + x;
    if (!mask[p] && isBg(p * 4)) { mask[p] = 1; stack.push(p); }
  };
  for (let x = 0; x < w; x++) { seed(x, 0); seed(x, h - 1); }
  for (let y = 0; y < h; y++) { seed(0, y); seed(w - 1, y); }
  while (stack.length) {
    const p = stack.pop();
    const x = p % w, y = (p / w) | 0;
    if (x > 0) seed(x - 1, y);
    if (x < w - 1) seed(x + 1, y);
    if (y > 0) seed(x, y - 1);
    if (y < h - 1) seed(x, y + 1);
  }

  // 只保留主體（最大連通區塊）＋ 主體附近的大塊碎片，剔除孤立雜點
  const visited = new Uint8Array(w * h);
  const comps = [];
  for (let p0 = 0; p0 < w * h; p0++) {
    if (mask[p0] || visited[p0]) continue;
    const pixels = [];
    let cx0 = w, cy0 = h, cx1 = 0, cy1 = 0;
    const q = [p0]; visited[p0] = 1;
    while (q.length) {
      const c = q.pop(); const x = c % w, y = (c / w) | 0;
      pixels.push(c);
      if (x < cx0) cx0 = x; if (x > cx1) cx1 = x; if (y < cy0) cy0 = y; if (y > cy1) cy1 = y;
      const nb = [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1, y > 0 ? c - w : -1, y < h - 1 ? c + w : -1];
      for (const n of nb) if (n >= 0 && !mask[n] && !visited[n]) { visited[n] = 1; q.push(n); }
    }
    comps.push({ pixels, cnt: pixels.length, cx0, cy0, cx1, cy1 });
  }
  comps.sort((a, b) => b.cnt - a.cnt);
  const main = comps[0];
  if (main) {
    const pad = 24;
    for (let i = 1; i < comps.length; i++) {
      const c = comps[i];
      const nearMain = c.cx1 >= main.cx0 - pad && c.cx0 <= main.cx1 + pad && c.cy1 >= main.cy0 - pad && c.cy0 <= main.cy1 + pad;
      const big = c.cnt >= main.cnt * 0.01;
      if (!(nearMain && big)) for (const p of c.pixels) mask[p] = 1;
    }
  }

  // 先將底色像素的 alpha 歸零（含最外圈）
  for (let p = 0; p < w * h; p++) if (mask[p]) data[p * 4 + 3] = 0;

  // 邊緣柔化：緊鄰底色的前景像素，依與底色的距離給部分透明度，去掉白邊
  const distBg = (i) => Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      if (mask[p]) continue;
      if (mask[p - 1] || mask[p + 1] || mask[p - w] || mask[p + w]) {
        const d = distBg(p * 4);
        if (d < 76) {
          const a = Math.max(0, Math.min(1, (d - 14) / 62));
          data[p * 4 + 3] = Math.round(data[p * 4 + 3] * a);
        }
      }
    }
  }
  let removed = 0; for (let p = 0; p < w * h; p++) if (mask[p]) removed++;
  return { bg, removedPct: removed / (w * h) * 100 };
}

/* ---------- 2. 裁切 + 統一畫布對位 ---------- */
async function normalize(img) {
  const { data, w, h } = img;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 24) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) throw new Error("圖片全透明，找不到人物");
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;

  const cropped = await sharp(data, { raw: { width: w, height: h, channels: 4 } })
    .extract({ left: x0, top: y0, width: bw, height: bh }).png().toBuffer();

  const scale = Math.min(SPEC.charH / bh, SPEC.maxW / bw);
  const nw = Math.max(1, Math.round(bw * scale)), nh = Math.max(1, Math.round(bh * scale));
  const resized = await sharp(cropped).resize(nw, nh, { fit: "fill", kernel: "lanczos3" }).png().toBuffer();

  const left = Math.round((SPEC.w - nw) / 2);
  const top = SPEC.baseline - nh;
  const canvas = await sharp({
    create: { width: SPEC.w, height: SPEC.h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } }
  }).composite([{ input: resized, left, top }]).png().toBuffer();

  return { canvas, bw, bh, nw, nh, left, top };
}

/* ---------- 3. 內嵌回 index.html 的 SPR 區塊 ---------- */
function parseSpr(block) {
  const entries = [];
  for (const line of block.split("\n")) {
    const m = line.match(/^\s*(\w+):\{ key:"(\w+)", (.+) \},?\s*$/);
    if (!m) continue;
    const themes = {};
    for (const t of m[3].matchAll(/(\w+):"(data:image\/\w+;base64,[^"]+)"/g)) themes[t[1]] = t[2];
    entries.push({ key: m[1], themes });
  }
  return entries;
}

function serializeSpr(entries) {
  const themeOrder = ["ink", "lh", "q"];
  const lines = entries.map((e, i) => {
    const ts = Object.keys(e.themes).sort((a, b) => {
      const ia = themeOrder.indexOf(a), ib = themeOrder.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
    const body = ts.map(t => `${t}:"${e.themes[t]}"`).join(", ");
    return `  ${e.key}:{ key:"${e.key}", ${body} }${i < entries.length - 1 ? "," : ""}`;
  });
  return "var SPR = {\n" + lines.join("\n") + "\n};";
}

function embed(updates) {
  let html = fs.readFileSync(HTML, "utf8");
  const before = Buffer.byteLength(html);
  const start = html.indexOf("var SPR = {");
  if (start < 0) throw new Error("index.html 找不到 var SPR = {");
  const end = html.indexOf("\n};", start) + 3;
  const entries = parseSpr(html.slice(start, end));
  for (const u of updates) {
    let e = entries.find(x => x.key === u.key);
    if (!e) { e = { key: u.key, themes: {} }; entries.push(e); }
    e.themes[u.theme] = u.dataUri;
  }
  html = html.slice(0, start) + serializeSpr(entries) + html.slice(end);
  fs.writeFileSync(HTML, html);
  return { before, after: Buffer.byteLength(html), entries: entries.length };
}

/* ---------- 4. 主流程 ---------- */
async function main() {
  fs.mkdirSync(SRC, { recursive: true });
  fs.mkdirSync(DIST, { recursive: true });

  const jobs = new Map(); // "key_theme" -> { key, theme, raw?, src? }
  const scan = (dir, re, kind) => {
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(re);
      if (!m) continue;
      if (onlyTheme && m[2] !== onlyTheme) continue;
      const id = m[1] + "_" + m[2];
      if (!jobs.has(id)) jobs.set(id, { key: m[1], theme: m[2] });
      jobs.get(id)[kind] = path.join(dir, f);
    }
  };
  scan(RAW, /^(\w+)_(\w+)_raw\.png$/i, "raw");
  scan(SRC, /^(\w+)_(\w+)\.png$/i, "src");

  if (!jobs.size) { log("沒有找到任何 art/raw/*_raw.png 或 art/src/*.png"); return; }

  const updates = [];
  log("角色      風格   來源    原始 bbox        去背    輸出(人物)      WebP");
  for (const { key, theme, raw, src } of jobs.values()) {
    let img;
    let source;
    if (raw) {
      source = "raw";
      img = await sharp(raw).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      img = { data: img.data, w: img.info.width, h: img.info.height };
      cutout(img);
    } else {
      source = "src";
      img = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      img = { data: img.data, w: img.info.width, h: img.info.height };
    }
    const n = await normalize(img);
    const srcPath = path.join(SRC, `${key}_${theme}.png`);
    fs.writeFileSync(srcPath, n.canvas);

    const webp = await sharp(n.canvas).resize({ height: SPEC.outH }).webp({ quality: 80, alphaQuality: 92, effort: 5 }).toBuffer();
    const distPath = path.join(DIST, `${key}_${theme}.webp`);
    fs.writeFileSync(distPath, webp);
    updates.push({ key, theme, dataUri: "data:image/webp;base64," + webp.toString("base64") });

    log(
      key.padEnd(8), theme.padEnd(5), source.padEnd(6),
      `${n.bw}×${n.bh}`.padEnd(16),
      (img.w + "×" + img.h).padEnd(8),
      `${n.nw}×${n.nh}`.padEnd(14),
      kb(webp.length)
    );
  }

  if (!noEmbed) {
    const r = embed(updates);
    log(`\n已內嵌 ${updates.length} 張圖到 index.html（${kb(r.before)} → ${kb(r.after)}）`);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
