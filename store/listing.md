# Chrome ウェブストアの申請内容

[デベロッパー ダッシュボード](https://chrome.google.com/webstore/devconsole)で「新しいアイテム」を押し、`pnpm zip` で作った zip を上げてから、下の内容を貼る。名前と短い説明は zip の中の `_locales` から入る。

## ストアの掲載情報

- カテゴリ: ツール
- 言語: English。日本語は「言語」の切り替えから、説明とスクリーンショットを足す
- スクリーンショット: `store/en/` と `store/ja/` の 3 枚ずつ
- プロモーション タイル（小）: `store/promo-440x280.png`
- ホームページ: https://github.com/meltin/draw-and-save-full-page
- サポート: https://github.com/meltin/draw-and-save-full-page/issues

### 説明（English）

```
Draw right on any web page, then save the whole page, drawings included, as a PNG or PDF.

DRAW
• Pen, highlighter, arrow, rectangle and text
• Numbered markers that count up as you click
• Blur for names, emails and anything else you don't want to share
• Spotlight that darkens everything around what matters
• Move, resize, rotate or restyle anything later, with undo and redo

SAVE
• It scrolls for you, from top to bottom
• Full screen resolution, never scaled down
• Fixed headers appear once, and images that load late are waited for
• Very long pages are split into several PNG files or PDF pages

PRIVATE BY DESIGN
• Page images are processed in your browser and never sent anywhere
• Blurred areas are replaced with averaged colors, so the original text is not in the saved file
• No account, no ads, no analytics
• It can only see a tab after you open the extension on it

Press Alt+Shift+D (Option+Shift+D on Mac) to start drawing.

It cannot run on chrome:// pages or the Chrome Web Store. Content that overflows sideways is not captured, and frames embedded from other sites are captured only as far as they are visible.

Open source: https://github.com/meltin/draw-and-save-full-page
```

### 説明（日本語）

```
Web ページに直接描いて、描いたものごとページ全体を PNG か PDF で保存できます。

■ 描く
・ペン、蛍光ペン、矢印、四角、テキスト
・押すたびに 1、2、3 と増える番号
・名前やメールアドレスなど、見せたくない所を隠すぼかし
・見てほしい所のまわりを暗くするスポットライト
・描いたものは、あとから動かす、伸ばす、回す、色を変えることができます。取り消しとやり直しもできます

■ 保存する
・上から下まで自動でスクロールします
・画面の解像度のまま保存し、縮小しません
・固定されたヘッダーは 1 回だけ写し、遅れて出る画像は待ってから撮ります
・とても長いページは、PNG なら複数のファイル、PDF なら複数のページに分けます

■ 外に送りません
・ページの画像はブラウザの中だけで処理し、どこにも送りません
・ぼかした所は平均の色で塗りつぶすので、保存したファイルに元の文字は残りません
・アカウント、広告、利用状況の計測はありません
・見られるのは、この拡張を開いたタブだけです

Alt+Shift+D（Mac は Option+Shift+D）で描き始められます。

chrome:// のページと Chrome ウェブストアでは使えません。横にはみ出した部分は写らず、別のサイトを埋め込んだ枠の中は見えている所だけが写ります。

ソースコード: https://github.com/meltin/draw-and-save-full-page
```

## プライバシーへの取り組み

### 単一用途

```
Let the user draw on the current web page and save the whole page, with the drawings, as a PNG or PDF file.
```

### 権限が必要な理由

**activeTab**

```
Used to take screenshots of the tab (chrome.tabs.captureVisibleTab) and to add the drawing tools to the page. Access is given only to the tab where the user clicks the extension's button or presses its shortcut.
```

**scripting**

```
Used to inject the extension's own bundled scripts into the active tab: draw.js shows the drawing toolbar, and page.js scrolls the page while it is being captured and then restores it. No remote code is injected.
```

**offscreen**

```
Used to turn the stitched screenshots into a PNG or PDF Blob and save it through a blob URL (URL.createObjectURL), which is not available in a service worker. The offscreen document closes itself about a minute after saving.
```

**storage**

```
Used to remember the last color and line width the user picked. Nothing else is stored.
```

### リモートコード

「いいえ、リモートコードを使用していません」

### データの使用

- **「ウェブサイトのコンテンツ」だけにチェックする。** 手元で処理するだけでも、画面を撮る拡張は申告が要る（[公式の FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq) の 2、3、14）
- 下の 3 つの確認には、すべてチェックする（売らない、目的外に使わない、信用の判断に使わない）
- プライバシーポリシー: https://github.com/meltin/draw-and-save-full-page/blob/main/PRIVACY.md

## 配布

- 公開、すべての地域、無料
