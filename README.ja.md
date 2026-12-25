# offline-md-editor-viewer

[![GitHub](https://img.shields.io/badge/GitHub-repository-black?logo=github)](https://github.com/ishizakahiroshi/offline-md-editor-viewer)
[![Microsoft Store](https://img.shields.io/badge/Microsoft%20Store-Windows%20app-0067b8?logo=data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyMyAyMyIgZmlsbD0iI2ZmZiI+PHBhdGggZD0iTTAgMGgxMXYxMUgweiIvPjxwYXRoIGQ9Ik0xMiAwaDExdjExSDEyeiIvPjxwYXRoIGQ9Ik0wIDEyaDExdjExSDB6Ii8+PHBhdGggZD0iTTEyIDEyaDExdjExSDEyeiIvPjwvc3ZnPg==)](https://apps.microsoft.com/detail/9N9FDS8BB2F6)
![Languages](https://img.shields.io/badge/UI_languages-13-blue)
![Platform](https://img.shields.io/badge/platform-Browser%20%7C%20Windows-lightgrey)
![License](https://img.shields.io/badge/license-MIT-green)

<p>
  <img src="./docs/assets/screenshot-browser-en.png" alt="ブラウザ版スクリーンショット" width="49%">
  <img src="./docs/assets/screenshot-desktop-ja.png" alt="Windows デスクトップ版スクリーンショット" width="49%">
</p>

## デモ

https://github.com/user-attachments/assets/00d80cbc-ca93-4cfd-86d3-5299895d06b7

手元の Markdown をブラウザまたは Windows デスクトップアプリで編集・プレビューするための、オフラインファーストなツールです。

`.md` を開いて左側で編集、右側でプレビュー、そのまま元のファイルに上書き保存。アカウント登録も同期もなく、起動から終了までネットワークに触れずに完結します。

**完全オフラインで動作します。** `marked`、`DOMPurify`、`encoding-japanese`、`highlight.js`、MathJax はインライン化して同梱しており、`Feather Icons` の SVG アイコンも HTML に埋め込み済みのため、アプリ読み込み時に CDN や外部サービスへの通信は発生しません。外部リンクは、設定の「外部リンク」を有効にして `http` / `https` リンクをクリックした場合だけブラウザで開きます。

[English README](./README.md)

> **まずはブラウザ版がおすすめです。** 使ってみて、ちょっと使いにくいと感じたり、デスクトップ版の機能が必要と感じたときにデスクトップ版をお試しください。

## すぐ使う

**Windows デスクトップ版は [Microsoft Store](https://apps.microsoft.com/detail/9N9FDS8BB2F6) からのインストールをおすすめします。** パッケージは Microsoft によって署名されるため SmartScreen 警告が出ず、更新もストア経由で届きます。動作条件は Windows 11（build 22000）以降です。

それ以外のファイルは [GitHub Releases](https://github.com/ishizakahiroshi/offline-md-editor-viewer/releases/latest) から入手できます。

| やりたいこと | ダウンロード |
| --- | --- |
| Chrome ですぐ試す | `offline-md-editor-viewer.html` |
| Windows アプリを USB から使う / Windows 10 で使う | `offline-md-editor-viewer.exe` |
| ブラウザ版を保管・再配布する | `offline-md-editor-viewer-browser-vX.X.X.zip` |
| Windows 版を保管・再配布する | `offline-md-editor-viewer-desktop-vX.X.X-win-x64-portable.zip` |

## npm で試す（Node.js 22+）

Node.js 22 以降があれば、コマンド 1 つでブラウザ版（単一 HTML ファイル）を既定のブラウザで開けます。

```bash
# まず試す
npx offline-md-editor-viewer

# 常用するならグローバルインストール
npm i -g offline-md-editor-viewer
offline-md-editor-viewer
```

npm パッケージはブラウザ版だけを同梱した小さなランチャーです。Windows デスクトップ版は npm では配布していません。[Microsoft Store](https://apps.microsoft.com/detail/9N9FDS8BB2F6) からインストールするか、ポータブル exe を [GitHub Releases](https://github.com/ishizakahiroshi/offline-md-editor-viewer/releases/latest) からダウンロードしてください。

## こんな人に向いています

- **ビルドもインストールも不要。** ブラウザ版は単一 HTML ファイルを開くだけで動作し、Windows デスクトップ版は Microsoft Store からインストールするか、USB に置けるポータブル `.exe` として使えます。
- **書いたものは手元に残ります。** ファイル内容をどこかへ送信する処理はなく、保存は元ファイルへの上書きだけです。書きかけの控えと、開いていた文書の記録は、このパソコンの中だけに残ります（設定で切れます）。
- **書きながら結果が見えます。** タイプに合わせてプレビューが更新され、左右パネルはスクロール同期します。
- **フォルダ単位で扱えます。** 一度フォルダを指定すれば、左側のツリーから `.md` を選んで開けます。ノート集やドキュメントツリーの確認に。
- **すばやい移動と集中表示。** コマンドパレット（`Ctrl/Cmd+K`）、見出しアウトライン、集中表示、最近使ったファイル一覧、未保存変更の差分表示に対応。
- **書いた量がひと目で分かります。** ステータスバーに文字数・単語数・推定読了時間を表示し、ツールバーの現在ファイル名とフルパスはそれぞれワンクリックでコピーできます。
- **読みやすいデフォルト。** 見出し・表・引用・シンタックスハイライト付きコードブロックに調整したダーク/ブルー/ライトテーマ、文字サイズ変更にも対応。
- **UI は 13 言語。** English / 日本語 / 简体中文 / 繁體中文 / Español / Deutsch / 한국어 / Português (Brasil) / Русский / Tiếng Việt / Français / Italiano / Bahasa Indonesia

## Markdown フォルダでの作業

- 開いたフォルダ全体を本文検索できます。結果の相対パスで同名ファイルを区別し、繰り返し読む節には見出しのしおりを付けられます。プレビューの読み幅・行間はペイン倍率と別に調整できます。
- 保存履歴は文書ごとに有効にします。上書き前の版を新しいタブで開き、現在の原稿と見比べられます。履歴は直近10版、7日間、全体で100 MiBまで保持します。
- Markdown の表をセル単位で編集したり、PNG を文書のフォルダへ挿入したりできます。プレビューで確認し、原稿を保存してください。
- 渡す前にリンク・画像・見出しの参照先を点検できます。Ctrl/Cmd+P または「印刷・PDF」から、整形した本文を印刷したりPDFとして保存したりできます。印刷はカラーが既定です。「印刷」横の歯車からグレースケールへの切り替え、ダーク背景の有効化、文字サイズの調整ができます。プレビューで文字を選択し、右クリックすると Markdown と書式付きのコピーを選べます。プレーンテキスト欄には表示文字が貼り付きます。

## セキュリティ / プライバシー

- **ファイルをアップロードしません。** Markdown ファイルはブラウザまたはデスクトップ WebView 内でローカルに読み込み・描画します。
- **CDN を使いません。** 実行時ライブラリとアイコンはアプリに同梱しています。
- **アプリから外部通信しません。** ブラウザ版は Content Security Policy の `connect-src 'none'` を使います。デスクトップ版はアプリ内部の IPC（`connect-src ipc: http://ipc.localhost`）だけを許可し、アプリの外へは接続しません。
- **外部リンクは任意です。** `http` / `https` リンクは、設定で「外部リンク」を有効にしてクリックした場合だけ開きます。
- **デスクトップ版のファイルアクセスは範囲を限定します（Windows）。** デスクトップ版は、開く・保存する・関連付けで起動する・ドロップして認可したフォルダの中だけを読み書きします。その外のパスは Rust 側で拒否します。このバージョンへ更新した直後は、フォルダを一度開き直すと再び認可されます。

## 使い方の流れ

```mermaid
flowchart LR
    A[📁 フォルダ<br/>を開く] --> B[📝 ファイル<br/>を選ぶ]
    B --> C[✏️ 左で<br/>編集]
    C --> D[👁 右で<br/>プレビュー]
    D --> E[💾 上書き<br/>保存]
    C -.即時反映.-> D
```

左側のソースを編集すると右側のプレビューに即時反映され、`保存（上書き）` を押すと、確認なしで元のファイルへ書き戻します。ステータスバーの左端に `● 未保存` か、保存した時刻が出ます。保存すると文字が失われるときは、止まって確認します。ほかのアプリが書き換えたファイルは、上書きしません。自分で直していない文書をほかのアプリが書き換えたときは、アプリに戻ると読んでいた場所のまま新しい内容になり、前の内容に戻す（読み取り中は見比べる）こともできます。自分も直しているときは、違いを見てから新しい内容にする・別名で保存する・保存時に上書きするかを選べます。時刻の横の `保存前に戻す` を押すと、ファイルだけが直前の保存の前に戻り、画面の文章は残ります。単体ファイルだけを開くこともできます。

`Ctrl/Cmd+F`（または見えている欄の見出しにある検索ボタン）で、編集モード・読み取り専用・プレビューのみのどの表示でも、見えている欄の上部に検索バーを開けます。ソース欄が表示された編集モードでは、`Ctrl/Cmd+H` または `Ctrl/Cmd+R` で置換操作まで展開できます。`Enter` で次の一致、`Shift+Enter` で前の一致へ移動し、`Esc` で閉じます。大小文字区別、単語単位、正規表現検索に対応しています。なお正規表現置換では、前後の文脈に依存する後読み/先読み（例: `(?<=foo)bar`）は、置換が一致した部分文字列ごとに適用される都合上、正しく置換されない場合があります。

編集モードでは、`Tab` で字下げし、`Shift+Tab` で 1 段戻します。箇条書きの行と、文字を選んでいるときは、行ごと 1 段動きます。ほかの場所の `Tab` は、空白 2 つを入れます（`.tsv` と、行頭をタブで字下げしているファイルでは、タブの文字）。キーボードで本文の外へ出るときは、`Esc` の後に `Tab` を押します。

開いた文書が文字化けしているときは、ステータスバーで別の文字コードを選びます。その文字コードで読んだ見本と、読めない文字の数が窓に出ます。`この文字コードで読み直す` を押すまで、文書は変わりません。

MathJax で Markdown プレビューに TeX 数式を表示できます。インライン数式は `$...$`、別行数式は `$$...$$` で書きます。`$5 と $10` のような金額は文字のまま表示され、`\$` と書けば必ずドル記号になります。コードとコードブロックの中も文字のままです。設定の「数式の組版」を OFF にすると TeX のソースをそのまま表示します。

`Ctrl/Cmd+K`（または `Ctrl/Cmd+Shift+P`）でコマンドパレットを開き、主要な操作をキーボードから実行できます。集中表示は周囲のパネルを隠して執筆に集中でき、「集中表示を終わる（Esc）」ボタンか `Esc` で元に戻ります。
開いている文書はエディタ上部にタブとして並びます。タブをクリックすると切り替わります。本文・アンドゥ履歴・カーソル位置・文字コード・BOM・改行コード・読み取り専用は文書ごとに保持されるので、タブを切り替えても別の文書の設定が混ざることはありません。`+` は無題のタブを新しく開きます（すでに空のままの無題タブがあれば、それを再利用します）。`新規` はフォルダを開いているときはそのフォルダ内にファイルを作り、開いていないときは無題のタブを開くか空の無題タブを再利用します。どちらの場合も、いま編集中の内容を置き換えることはなくなりました。未保存のタブには印が付き、閉じるときに「保存して閉じる／破棄／戻る」を確認します。ウィンドウを閉じるときも未保存の文書を 1 件ずつ同じ形で確認し、どれか 1 つでも取り消すと終了しません。

ソース・プレビューのヘッダーにある倍率ボタン（100%）をクリックすると、「−／100%に戻す／＋」で文字の大きさを変えられます。本文上の Ctrl＋ホイールでも10ポイント刻み（50〜200%）で調整できます。上に回すと拡大、下に回すと縮小し、Ctrl＋0で最後にポインターを置いた側、またはフォーカスした側を100%へ戻します。現在の倍率はヘッダーに常時表示し、再読み込みまで保持します。設定の「アプリ全体の文字サイズ」は画面全体に効き、その大きさを本文倍率の100%の基準にします。

タブ、またはタブ列の空きを右クリックすると、新しいタブ・閉じる系（このタブ／他のタブ／右側のタブ）・コピー系（ファイル名／パス）のメニューが出ます。Desktop 版では、ファイルの場所をエクスプローラーで開く項目も出ます。

## ブラウザだけで使う

[GitHub Releases](https://github.com/ishizakahiroshi/offline-md-editor-viewer/releases) ページに2つの選択肢があります。

1. **`offline-md-editor-viewer.html`** — 単一ファイル。すぐ試したい方はこちら。ダウンロードしてそのまま Chrome で開けます。
2. **`offline-md-editor-viewer-browser-vX.X.X.zip`** — README / CHANGELOG / LICENSE / LICENSES/ を同梱。保管や再配布にはこちらを推奨。

単体 HTML は完全な self-contained ファイルです。`marked`・`DOMPurify`・`encoding-japanese`・`highlight.js`・MathJax・`Feather Icons` の SVG セットがすべてインライン化されており、余分なフォルダは不要で、ファイルを開くだけでオフライン動作します。ライセンス全文は About ダイアログ → **ライセンス本文を表示** からいつでも確認できます。

1. `offline-md-editor-viewer.html`（またはブラウザ版 ZIP から展開）を Chrome で開く（ダブルクリックまたは Chrome へドラッグ&ドロップ）
2. `.md` を読み込む（ドラッグ&ドロップ または ファイル選択）
3. 左側で編集し、`保存（上書き）`

別の名前で残すときは `別名で保存` を使います。中身のある別のファイルを選ぶと、ブラウザがそのファイルを先に空にするため、前の中身は残りません。

> **リポジトリを clone した場合:** `apps/browser/offline-md-editor-viewer.html` を開き、`apps/browser/lib/` はそのままにしてください。ソース版 HTML はこのフォルダのライブラリを読み込むため、`lib/` を削除すると Markdown のレンダリングと数式組版が動かなくなります。なお、ソース版では About ダイアログの「ライセンス本文を表示」が空になります（ライセンス全文の埋め込みはリリース版のみ）。ライセンスファイルは `LICENSES/` ディレクトリを直接参照してください。

macOS / Linux では当面ブラウザ版をご利用ください。デスクトップアプリは現在 Windows のみビルド対象です。

## Windows デスクトップアプリで使う

**入手方法 1 — Microsoft Store（推奨）。** [offline-md-editor-viewer](https://apps.microsoft.com/detail/9N9FDS8BB2F6) をストアからインストールできます。パッケージは Microsoft によって署名されるため SmartScreen 警告は出ず、更新もストア経由で届きます。動作条件は Windows 11（build 22000）以降です。なお、ストア版はシステム管理下の場所にインストールされるため、下記のポータブル運用（USB メモリで持ち歩く）は利用できません。ポータブル運用が必要な場合は GitHub Releases の exe をご利用ください。

**入手方法 2 — GitHub Releases。** [GitHub Releases](https://github.com/ishizakahiroshi/offline-md-editor-viewer/releases) ページに2つのファイルがあります。

1. **`offline-md-editor-viewer.exe`** — 単一ポータブルファイル。すぐ試したい方はこちら。ダウンロードしてそのまま実行できます（インストール不要）。
2. **`offline-md-editor-viewer-desktop-vX.X.X-win-x64-portable.zip`** — README / CHANGELOG / LICENSE / LICENSES/ を同梱。保管や再配布にはこちらを推奨。

exe はポータブルです。インストール不要で、USB メモリからも直接実行できます。デスクトップ版はブラウザ版と同じ単一 HTML を Tauri の WebView で読み込むため、フロントエンドコードは両版で完全に共通です。About ダイアログ → **ライセンス本文を表示** から、Web 依存（marked / DOMPurify / encoding-japanese / highlight.js / MathJax / Feather Icons）と exe に静的リンクされた Tauri/Rust クレートすべてのライセンス全文を確認できます。

- `offline-md-editor-viewer.exe` をダブルクリックで起動（インストール不要）
- ツールバーからファイルやフォルダを開き、編集・保存します

直近のフォルダパスを覚えているので、ブラウザ版のような再許可プロンプトなしで前回のフォルダを開け、「続きを開く」から前回開いていたタブ・カーソル・読んでいた場所も許可の確認なしで戻せます。設定を引き継ぐ必要がなければ、exe 単体で利用できます。初回起動時に、WebView2 のユーザーデータ保存用として exe と同じ階層へ `offline-md-editor-viewer-userdata/` ディレクトリが自動作成されます。設定も一緒に持ち運びたい場合は、exe と `offline-md-editor-viewer-userdata/` を同じフォルダに入れたまま移動してください。未署名の実行ファイルなので、初回起動時に SmartScreen 警告が出ることがあります。

macOS 版のデスクトップアプリを作る予定はありません。macOS ではブラウザ版をご利用ください。Linux 版は検討中です。それまではブラウザ版をご利用ください。

## ブラウザ版とデスクトップ版の違い

レンダリング・編集・プレビューの中核機能は両版とも同じ HTML を共有しているため、**機能差はありません**。違いは環境（OS 連携・ブラウザサンドボックス）に由来します。

| 観点 | ブラウザ版 | デスクトップ版 |
| --- | :---: | :---: |
| 保護フォルダ（Desktop / Documents / Downloads 等）への直接アクセス | | ✓ |
| 再許可プロンプトなしで前回フォルダを復元 | | ✓ |
| 設定の持ち運び（exe と `offline-md-editor-viewer-userdata/` を一緒に移動すると、言語・テーマ等を引き継げる） | | ✓ |
| 単体ファイルを開く/ドロップしたときに親フォルダツリーを表示 | | ✓ |
| 関連付け起動（エクスプローラーで右クリック→「プログラムから開く」） | | ✓ |
| エクスプローラー連携（ファイル一覧タイトルのパスをクリックで開く） | | ✓ |
| フォルダのドラッグ&ドロップ | ✓ | ✓ |
| ツリー内でのファイル/フォルダの作成・削除 | ✓（Chrome 標準の File System Access API 利用時） | ✓ |
| ツリー内でのファイル名変更 | ✓（Chrome 標準の File System Access API 利用時） | ✓ |
| ツリー内でのフォルダ名変更 | | ✓ |
| ツリー内でのファイル/フォルダのドラッグ&ドロップ移動 | ✓（Chrome 標準の File System Access API 利用時） | ✓ |
| 外部からドラッグ&ドロップしたファイル/フォルダを開いているツリーへコピー | ✓（Chrome 標準の File System Access API 利用時） | ✓ |
| エクスプローラーからファイルを開くと、別のコピーを起動せず実行中のウィンドウにタブが増える | | ✓ |

デスクトップ版では、アプリの起動中にエクスプローラーから別の `.md` を開くと、アプリがもう 1 つ起動するのではなく、既存のウィンドウにタブが増えてそのウィンドウが前面に出ます。すでに開いているファイルなら、そのタブが選択されるだけです。別のフォルダに置いたコピー同士は独立したままなので、USB メモリのポータブル版とインストール済みの版が 1 つのウィンドウにまとまってしまうことはありません。

## Windows デスクトップアプリのビルド

前提: Node.js、Rust stable、Microsoft C++ Build Tools、Windows の WebView2 Runtime。
Tauri CLI は `npm ci` により `@tauri-apps/cli` としてローカルに入るため、グローバルインストールは不要です。

```powershell
cd apps/desktop
npm ci
npm run dev
npm run build
```

`npm run dev` は Tauri の開発ウィンドウを起動します。`npm run build` は `apps/desktop/src-tauri/target/release/offline-md-editor-viewer.exe` をポータブル実行ファイルとして生成します（インストーラーは作成されません）。

> アプリを利用するだけなら、配布されている `offline-md-editor-viewer.exe` を直接実行してください。上記のビルド手順は、自分のローカル環境でビルドを試したい人向けです。

## 対応ファイル形式

バイナリ形式（画像・コンパイル済みバイナリ・アーカイブ等）以外のファイルであれば、拡張子を問わず開いて編集・保存できます。ファイル形式によってプレビューの有無が変わります。

### Markdown（プレビューあり）

- `.md`, `.markdown`

### その他すべてのテキストファイル（プレビューなし。ソース側のみで表示・編集・保存可）

バイナリでないファイルであれば何でも開けます。例：

- ドキュメント: `.txt`, `.log`, `.rst`, `.adoc`
- ソースコード: `.js`, `.ts`, `.py`, `.go`, `.sh`, `.rb`, `.java`, `.c`, `.cpp` 等
- 設定: `.json`, `.yml`, `.yaml`, `.toml`, `.ini`, `.conf`, `.xml`
- データ: `.csv`, `.tsv`
- DB / 差分: `.sql`, `.diff`, `.patch`
- 環境変数: `.env` および `.env.*`（`.env.local`、`.env.production` など）
- ドットファイル: `.gitignore`, `.gitattributes`, `.editorconfig`, `.dockerignore`, `.npmrc`, `.prettierrc`, `.eslintrc`

Markdown 以外を開いた場合は、右側のプレビュー領域に「このファイル形式のプレビューはありません」と表示されます。左側のソース領域では生テキストをそのまま閲覧・編集できます。

## Sample Files

- Markdown 記法サンプルは `apps/browser/docs/` にあります。
- このリポジトリを `フォルダ` で開き、左側の一覧から `apps/browser/docs/syntax-sample.md` または `apps/browser/docs/syntax-sample.ja.md` を選んでください。

## Folder List

- `フォルダ` を使うと、フォルダとファイルを左側のツリーに表示できます。ツリーは既定ですべての形式を表示し、バイナリファイルは開く時点で拒否します。
- ブラウザ版と Windows デスクトップ版のどちらでも階層フォルダを表示し、フォルダ行のクリックで開閉できます。
- ツリー内のファイルやフォルダは、別フォルダへドラッグ&ドロップすると移動できます。ツリーの空白へドロップすると、開いているルートフォルダ直下へ移動します。ブラウザ版では、Chrome 標準の File System Access API で書き込み可能なフォルダを開いている場合に利用できます。読み取り専用の旧式フォルダドロップでは移動できない場合があります。
- フォルダ選択は初回はブラウザ/OSの既定位置から始まり、次回以降は前回選択したフォルダ付近から開きます。
- ブラウザが対応している場合は、フォルダのドラッグ&ドロップでも中のファイルを表示できます。
- ブラウザ版では Chrome の安全制限により、デスクトップやドキュメントなどの特殊フォルダそのものは開けない場合があります。その場合は `Markdown` のような通常のサブフォルダを作って選択してください。
- Windows デスクトップ版のフォルダ一覧はネイティブのファイルアクセスを使うため、Chrome の保護フォルダ判定には制限されません。
- 単体ファイルをドロップすると、そのファイルを開きます。ブラウザ版では単体ファイルの open/drop から親フォルダ一覧を取得できない場合がありますが、Windows デスクトップ版では親フォルダを左側のツリーに表示します。

## Privacy / Security Notes

- ファイル内容を外部サーバーへ送信することはありません。
- `marked`、`DOMPurify`、`encoding-japanese`、`highlight.js`、MathJax はインライン化して同梱しており、`Feather Icons` の SVG アイコンも HTML に埋め込み済みのため、アプリ読み込み時に CDN への通信は発生しません。
- Markdown 内のリモート画像 URL は、ローカル限定の Content Security Policy によりブロックされ、自動読み込みされません。
- Markdown 内の外部リンクは、設定の「外部リンク」を有効にした場合だけブラウザで開きます。

## ダウンロードの検証

各リリースには `SHA256SUMS.txt` が添付されており、リリースノートの **SHA-256 Checksums** セクションにも同じ値が掲載されています。ダウンロードした ZIP を [Releases ページ](https://github.com/ishizakahiroshi/offline-md-editor-viewer/releases) の値と照合してください。

```powershell
Get-FileHash .\offline-md-editor-viewer-desktop-vX.X.X-win-x64-portable.zip -Algorithm SHA256
```

## ローカル設定

毎回設定し直さなくて済むように、一部の設定はブラウザのローカル保存領域に記憶します。記憶される項目は以下の通りです。

- UI 言語（初回はシステム/ブラウザ言語から自動判定、ユーザーが選択するとそれ以降は選択値を優先）
- テーマ（ダーク/ブルー/ライト）と文字サイズ
- 数式の組版（既定で有効。OFF にすると TeX のソースをそのまま表示）
- ファイル一覧の並び順、ツール行の表示/非表示
- カード（ファイル一覧 / ソース / プレビュー）の表示/非表示と幅
- アウトラインパネルの表示/非表示
- 最近使ったファイルの一覧・書きかけの控え・前回の続き（IndexedDB に保存。前回の続きは直近 3 窓ぶんまで保持し、「続きを開く」から前回のフォルダ・タブ・読んでいた場所へ戻せます）。書きかけの控えは文書の本文そのものを保存し、保存したとき、「破棄して閉じる」を選んだとき、設定の「書きかけと開いていた文書を覚えておく」を切ったとき、「今すぐ消す」を押したとき、または 30 日を過ぎたときに消えます。Web サーバーに置いたときは同じ配信元のほかのページからも読めます。Chrome では、手元の HTML ファイル（`file://`）として開いた場合も、同じブラウザプロファイルで開いた別の手元の HTML ファイルから読めます。Windows デスクトップ版では `offline-md-editor-viewer-userdata` の中に残ります。
- 印刷の設定（カラー・ダーク背景・文字サイズ）とプレビューの読みやすさの設定
- 見出しのしおり（IndexedDB に保存）
- 保存履歴を有効にした文書の、以前の版。文書の本文そのものを IndexedDB に保存し、7 日を過ぎると、次にアプリを開いたときに消えます。先に消すときは、保存履歴の画面の「この文書の履歴を消去」を使います。「設定をリセット」では消えません。
- 直近に開いたフォルダのハンドル（IndexedDB に保存。次回利用時に再度アクセス許可を求められる場合があります）

これらの値は設定したデバイス・ブラウザプロファイル内にのみ残ります。デバイス間・ブラウザ間で同期されることはありません。サイトデータの削除、シークレット/プライベートウィンドウの利用、ブラウザの切り替えで失われます。

## セルフホスト（任意）

本アプリはオフライン動作を主目的としていますが、リリース ZIP に含まれる単一ファイル `offline-md-editor-viewer.html` を Web サーバーに配置すれば、ブラウザから URL アクセスで利用することもできます。md ファイルをブラウザにドロップして整形プレビューする運用が可能です。

サーバー配信時もアプリのスクリプト自体は外部通信を行わず、ファイルはローカルブラウザ内で完結処理されます（`Content-Security-Policy: connect-src 'none'` で担保）。

## Browser Support

- ブラウザ版の動作確認対象: Google Chrome（最新安定版）
- Chrome では File System Access API が標準で利用できるため、通常は追加設定なしで `保存（上書き）`、フォルダ選択、上書きアクセスを使えます
- 元のファイルへ直接保存できない所（Firefox や Safari、別のコンピューターから `http://` で配信したページ）では、`保存` が `ダウンロード` に替わります。直した文書を、選んだ文字コード・BOM・改行のままダウンロードし、元のファイルは変えません。受け取れたかどうかはページからは分からないため、文書は未保存のまま扱います。
- その他のブラウザはリリース時の動作確認対象外です。閲覧・編集・プレビューは動作する場合がありますが、フォルダアクセスは利用できない場合があります。
- Windows デスクトップ版は、Chrome などの通常ブラウザではなく、Chromium ベースの Microsoft Edge WebView2 Runtime 上で動作します。Windows 11 では通常同梱されていますが、環境によっては WebView2 Runtime のインストールが必要です。

## Limitations

- Markdown の解釈は `marked` の仕様に依存します。
- レンダリング結果はエディタ表示と完全一致しない場合があります。
- 左右スクロール同期は比率ベースのため、厳密一致ではありません。
- フォルダ一覧にはブラウザの明示的な許可が必要です。Chrome では標準の File System Access API を使いますが、他ブラウザでは同等のローカルフォルダアクセスが使えない場合があります。
- ブラウザ版では、Desktop、Documents、Downloads など、ブラウザが保護対象または特殊フォルダと判断した場所は、ユーザーが選択しても開けないことがあります。
- 合計 300,000 字を超える文書では、折り返した行の番号がずれることがあります。

## License

- このリポジトリ: [MIT](./LICENSE)
- サードパーティ: [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)
- 同梱ライブラリのライセンス本文: [LICENSES](./LICENSES)
- MITライセンスの範囲で、商用利用・改変・再配布を含め自由に利用できます。

## Disclaimer

本ソフトウェアは MIT License に基づき、無保証で提供されます。利用により発生した損害について、作者およびコントリビューターは責任を負いません。
