# Cocogo

[繁體中文](README.md) | [English](README.en.md) | [日本語](README.ja.md) | [한국어](README.ko.md)

Cocogo は、外国語のウェブページを原文と訳文が 1 行ずつ並ぶ対訳表示にする Chrome 拡張機能です。既定の翻訳先は繁体字中国語（台湾）です。

Cocogo は Gabe 氏の [KISS Translator](https://github.com/fishjar/kiss-translator) をもとに改変したもので、GPL-3.0 で公開しています。gaopei0924 が独自に保守しており、KISS Translator の公式版ではありません。

## 主な機能

- ページ全体の対訳表示（Alt+Q、ツールバー、右クリックメニュー、ページ上のフローティングボタン）
- 選択したテキストの翻訳（翻訳ボックス、Alt+S）
- マウスホバー翻訳（左 Ctrl キーを押しながら段落にポインタを合わせる）
- 入力欄の翻訳（Alt+I。パスワード欄は送信しません）
- YouTube™ の対訳字幕
- サイトごとのルール、訳文スタイル、お気に入り単語、ショートカット、同期（任意）

## プライバシー

- 開発者はデータを一切収集しません。分析や広告のプログラムもありません。
- 翻訳するテキストは、ブラウザから選んだ翻訳サービスへ直接送られます。API キーはブラウザ内にだけ保存されます。
- API キーが未設定のときは、テキストを送信しません。
- 選んでいない第三者サービスを使う機能（キーがないときの Google 翻訳、オンライン辞書など）は、初めて設定画面を開いたときに説明し、同意するまでオフのままです。

詳しくは[プライバシーポリシー](https://gaopei0924.github.io/cocogo-rules/privacy.html)をご覧ください。

## インストール

- [Chrome ウェブストアからインストール](https://chromewebstore.google.com/detail/cocogo/oeafhcjagkjibcijbhppcjagfpcehddd)（自動で更新されます）
- 自分でビルドする場合は、次の手順で `build/chrome` を作り、`chrome://extensions` で「デベロッパー モード」をオンにして、「パッケージ化されていない拡張機能を読み込む」からそのフォルダを選んでください。

## ビルド

```sh
git clone https://github.com/gaopei0924/cocogo.git
cd cocogo
pnpm install
pnpm build:chrome   # build/chrome に出力
```

## ライセンス

GPL-3.0（[LICENSE](LICENSE)）。元の著作権表示と変更点は [NOTICE](NOTICE) をご覧ください。

## 連絡先

- [GitHub Issues](https://github.com/gaopei0924/cocogo/issues)
- support@wowgaopei.com
