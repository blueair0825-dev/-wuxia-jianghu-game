# 人物美術管線

`index.html` 是單檔遊戲，人物圖以 base64 內嵌在 `var SPR = {...}` 區塊。
這個資料夾讓換圖不用手改那串巨大的 base64：把圖丟進來、跑一次腳本就好。

## 目錄

```
art/
  raw/   <角色>_<風格>_raw.png   AI 生的白底原圖（1024×1024 也可）→ 自動去背
  src/   <角色>_<風格>.png       統一規格後的透明 PNG（512×768），可直接編輯
  dist/  <角色>_<風格>.webp      壓縮後要內嵌的圖（373×560）
  build.mjs                     管線腳本
  prompts.md                    六個角色的生圖 prompt（連環畫風）
```

- 角色 key：`gai` 丐幫、`shao` 少林、`hua` 華山、`tang` 唐門、`wu` 武當、`boss` 韓魁
- 風格 key：`ink` 水墨江湖、`lh` 連環畫、`q` Q 版明亮

## 用法

```bash
npm install            # 第一次：安裝 sharp
npm run art:build      # 處理 art/raw 與 art/src 裡所有圖，並內嵌回 index.html
node art/build.mjs --theme lh     # 只處理連環畫風格
node art/build.mjs --no-embed     # 只產生圖檔，不改 index.html
```

`raw/` 與 `src/` 同名時以 `raw/` 為準（會重新去背、覆寫 `src/`）。
只想微調 `src/` 的圖（例如手動修邊）就刪掉對應的 `raw/` 檔再跑。

## 規格（build.mjs 會強制對齊）

| 項目 | 值 |
|---|---|
| 畫布 | 512 × 768（2:3）、透明底 |
| 人物高度 | 676px（88%） |
| 腳底基線 | y = 724（下方留 44px 給落地影） |
| 左右上限 | 488px，超過會等比縮小 |
| 輸出 WebP | 高 560px、quality 80、alphaQuality 92 |

所有角色統一「人物高度」而不是統一畫布留白，所以並排時不會有人特別高。
韓魁在戰鬥中由 CSS 放大 1.18 倍（`.b-fighter.foe canvas`）。

## 去背邏輯（raw 圖）

1. 取四邊像素中位數當底色（白底或近白底）。
2. 從四邊洪水填充：與底色 L1 距離 ≤ 30 且彩度 ≤ 16 的像素視為背景。
3. 只保留最大連通區塊＋附近的大塊碎片，孤立雜點丟掉。
4. 緊鄰背景的前景像素做 1px 半透明柔化，去白邊。

AI 生圖請要求「純白背景、無地面、無陰影、無文字」，去背最乾淨。

## 新增角色或風格

- 新角色：在 `raw/` 放 `<newkey>_lh_raw.png` 再跑腳本，`SPR` 會自動多一個 key；
  遊戲端還要記得在 `SECTS` / `ALLY_DEFS` / HTML 裡接上該角色。
- 新風格：`raw/` 放 `<key>_<newtheme>_raw.png` → `SPR` 自動補上該風格；
  另外要在 `index.html` 加 `body[data-theme="newtheme"]` 的配色、切換鈕與 `THEMES` 清單。
  （`_sprImg` / `sprSrc` 在該風格缺圖時會退回 `ink`，不會破圖。）

## 目前連環畫立繪的來源

`raw/*_lh_raw.png` 由 Cherry Studio 內建生圖模型依 `prompts.md` 產出（1024×1024），
再經 `build.mjs` 去背、裁切、對位、轉檔。
