# 佐賀 × 福岡 7天6夜 最終住宿全攻略網站

本資料夾為可直接部署至 **GitHub Pages** 的純靜態繁體中文飯店攻略網站（不需個人電腦一直開機）；並內建**行前與入住實戰檢核表**的 Google 試算表全自動即時同步功能（選用）。

## 建議 GitHub 專案（Repository）名稱

- `2027-saga-fukuoka-hotels`（最清楚直覺，與本資料夾同名）
- `kyushu-2027-hotel-guide`
- `saga-fukuoka-2027-stays`

## GitHub Pages 部署步驟

1. 在 GitHub 建立一個新的 **`Public`** 倉庫（例如 `2027-saga-fukuoka-hotels`）。
2. 將本資料夾內的全部檔案（`index.html`、`styles.css`、`data.js`、`app.js`、`Code.gs`、`Google雲端同步設定教學.md`、`README.md`）上傳或推送到 `main` 分支根目錄：
   ```bash
   cd "/home/yj/Documents/2027.04.21-26 旅行規劃/2027-saga-fukuoka-hotels"
   git init -b main
   git add .
   git commit -m "feat: 2027 佐賀福岡最終飯店攻略與檢核表同步網站"
   git remote add origin https://github.com/<你的GitHub帳號>/2027-saga-fukuoka-hotels.git
   git push -u origin main
   ```
3. 到 GitHub 倉庫 **`Settings → Pages`** → `Branch` 選 **`main`**、資料夾選 **`/ (root)`** → 點 **`Save`**，等待 1–2 分鐘即可透過 `https://<你的GitHub帳號>.github.io/2027-saga-fukuoka-hotels/` 開啟（手機／電腦皆可使用）。

## 檢核表 Google 試算表即時同步

請參閱同資料夾內的 [Google雲端同步設定教學.md](Google雲端同步設定教學.md)，或直接點擊網站頁首「**☁️ 檢核同步：未設定**」依指示 2 分鐘完成綁定。設定完成後不需任何電腦常駐開機，你與旅伴打勾都會即時同步至同一份 Google 試算表。

## 本機預覽方式

```bash
cd "/home/yj/Documents/2027.04.21-26 旅行規劃/2027-saga-fukuoka-hotels"
python3 -m http.server 8765
```

接著在瀏覽器開啟 `http://127.0.0.1:8765/`。
