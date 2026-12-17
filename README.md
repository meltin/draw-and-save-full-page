## Draw & Save Full Page

ページ全体を自動でスクロールして撮り、PNG か PDF で保存する Chrome 拡張。ページに描いて、描いた線ごと保存する機能はこれから作る。

- 画面の解像度のまま保存し、縮小しない。1 枚に収まらない長さなら、PNG は複数のファイルに、PDF はページに分ける
- 固定ヘッダーなどは 1 回だけ写す。遅れて読み込まれる画像は待ってから撮る
- ページ自体ではなく内側の領域がスクロールするページも、その領域を伸ばして撮る
- 終わりのないページは、「ここまでで保存」で止めた所までを保存する
- 撮影が終わると、ページは元の状態とスクロール位置に戻る
- 撮った画像は外に送らない。権限は、ボタンを押したタブだけに効く `activeTab` と、警告の出ない `scripting`、`offscreen` だけを使う

### 撮れないもの

- 横にはみ出した部分
- 別のサイトを埋め込んだ枠（iframe）の中のスクロール
- `chrome://` のページや Chrome ウェブストアなど、Chrome が拡張に許していないページ

## 開発

```sh
pnpm install
pnpm build      # dist/ を作る
pnpm typecheck
pnpm lint
pnpm test       # 計算だけのテスト
pnpm test:e2e   # 拡張を入れた Chromium で撮り、保存されたファイルの画素を確かめる
```

e2e は、初回だけ `pnpm exec playwright install chromium` が要る。

手元の Chrome で使うには、`chrome://extensions` で「デベロッパー モード」を入れ、「パッケージ化されていない拡張機能を読み込む」で `dist` を選ぶ。

### 仕組み

| ファイル | 役割 |
| --- | --- |
| `src/popup.ts` | ボタンと進み具合 |
| `src/background.ts` | 全体の進行と `captureVisibleTab` |
| `src/page.ts` | ページの中で動く。スクロール、描画待ち、固定要素の出し分け、後始末 |
| `src/offscreen.ts` | 画像をつなぎ、ファイルとして保存する |
| `src/layout.ts` | どの画像のどの行をどこに置くか、どこで分けるかの計算 |
| `src/pdf.ts` | 画像を劣化させずに PDF にする |
