# 佐賀 × 福岡 7天6夜 最終住宿全攻略網站

本資料夾為可直接部署至 **GitHub Pages** 的純靜態繁體中文飯店攻略網站（不需個人電腦一直開機）；並內建**行前與入住實戰檢核表**的 Google 試算表全自動即時同步功能（選用）。

## 建議 GitHub 專案（Repository）名稱

- `2027-saga-fukuoka-hotels`（最清楚直覺，與本資料夾同名）
- `kyushu-2027-hotel-guide`
- `saga-fukuoka-2027-stays`

## GitHub Pages 部署步驟

1. 在 GitHub 建立一個新的 **`Public`** 倉庫（例如 `2027-saga-fukuoka-hotels`）。
2. 先在終端機切換至本專案資料夾，再將全部檔案（`index.html`、`styles.css`、`data.js`、`app.js`、`favicon.svg`、`Code.gs`、`Google雲端同步設定教學.md`、`README.md`）推送至 `main` 分支根目錄：
   ```bash
   git init -b main
   git add .
   git commit -m "feat: 2027 佐賀福岡最終飯店攻略與檢核表同步網站"
   git remote add origin https://github.com/<你的GitHub帳號>/2027-saga-fukuoka-hotels.git
   git push -u origin main
   ```
3. 到 GitHub 倉庫 **`Settings → Pages`** → `Branch` 選 **`main`**、資料夾選 **`/ (root)`** → 點 **`Save`**，等待 1–2 分鐘即可透過 `https://<你的GitHub帳號>.github.io/2027-saga-fukuoka-hotels/` 開啟（手機／電腦皆可使用）。

### 公開範圍與隱私提醒

- 若使用公開（`Public`）GitHub Repository 部署 GitHub Pages，**整個網站與 Repo 原始碼皆對網際網路公開可讀**。
- `index.html` 內的 `<meta name="robots" content="noindex, nofollow" />` **只會請搜尋引擎不要收錄網頁**，**不會限制任何人透過網址瀏覽公開網站或檢視公開 Repo**。
- 請勿將真實訂單編號、護照證件、個人帳號密碼或私密金鑰寫入網站原始碼；若需要僅限特定對象存取，請改用可設存取權限的私有託管方式。

## 檢核表 Google 試算表即時同步

請參閱同資料夾內的 [Google雲端同步設定教學.md](Google雲端同步設定教學.md)，或直接點擊網站頁首「**☁️ 檢核同步：未設定**」依指示約 2 分鐘完成綁定。設定完成後不需任何電腦常駐開機，你與旅伴打勾都會即時同步至同一份 Google 試算表。

## 本機預覽方式

先在終端機切換至專案資料夾，再執行：

```bash
python3 -m http.server 8765
```

接著在瀏覽器開啟 `http://127.0.0.1:8765/`。
