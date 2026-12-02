# 媒體編輯（浮水印）

一次選 1～5 張照片或影片，壓上一行文字浮水印（8 種文字樣式，可以調大小、顏色、透明度，直接在照片上拖曳位置），也可以從相簿加圖片（梗圖）上去、拖曳／旋轉／縮放，再存回 iPhone 相簿。純網頁，可以加到 iPhone 主畫面當 App 用，沒有網路也能用。

## 隱私

- 照片**只在你自己的手機瀏覽器裡處理**，不會上傳到任何地方。
- 沒有任何分析或追蹤程式；所有程式都放在這個 repo 裡，不從其他網站（CDN）載入。網頁用 Content-Security-Policy 擋掉所有對外連線。
- 存回相簿時會保留原本的拍攝日期，但會拿掉 GPS 地點和內嵌的小縮圖。

## 畫質

- 照片**保持原尺寸**（再大都不縮小）：照片一段一段處理，再用 `vendor/jpeg-encoder.js` 壓成 JPEG（品質 95、色彩不縮減 4:4:4）。
- iPhone 照片的 Display P3 廣色域會保留（舞台燈光等鮮豔顏色不會變淡）。

## 使用方式

1. 用 iPhone 的 Safari 打開網址，按「分享」→「加入主畫面」。
2. 打開 App，按「選擇照片」選 1～5 張。
3. 輸入文字，調整大小、顏色、透明度、位置（上面的預覽會跟著變）。
4. 按「加上浮水印」，做好後按「存到相簿」→ 在選單裡選「儲存影像」。

## 檔案說明

| 檔案 | 用途 |
|---|---|
| `index.html`、`app.css`、`app.js` | 整個 App（畫面、編輯、輸出） |
| `meta.js` | 讀照片的拍攝日期（EXIF）和色彩描述檔 |
| `vendor/mediabunny.min.mjs` | 讀寫影片檔用的 [Mediabunny](https://mediabunny.dev)（MPL-2.0，授權在 `vendor/MEDIABUNNY-LICENSE.txt`） |
| `video.js` | 影片：讀取、時間軸預覽、加上文字和圖片後存成新影片（保留聲音和直式方向） |
| `vendor/jpeg-encoder.js` | 分段壓縮 JPEG 的程式（Adobe／jpeg-js 的 BSD 授權版本改寫） |
| `sw.js` | 離線用：第一次打開時把 App 存起來，飛航模式也能開 |
| `manifest.json`、`app-icon-*.png` | 加到主畫面時的名稱和圖示 |
| `version.json` | 目前的版本號；網站發現新版會自動重新載入 |
| `tools/bump_version.py` | 每次改網站、上傳前執行，更新版本號 |
| `tools/make_icons.html` | 產生主畫面圖示（用瀏覽器打開、下載） |

## 在自己電腦上測試

```bash
python3 -m http.server 8000
```

打開 http://localhost:8000/ 。
