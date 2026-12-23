# Cocogo

[繁體中文](README.md) | [English](README.en.md) | [日本語](README.ja.md) | [한국어](README.ko.md)

Cocogo is a Chrome extension that turns foreign-language web pages into a bilingual view: one original line, then one translated line. Traditional Chinese (Taiwan) is the default target language.

Cocogo is based on [KISS Translator](https://github.com/fishjar/kiss-translator) by Gabe and is released under the GPL-3.0. It is maintained independently by gaopei0924 and is not an official KISS Translator release.

## Features

- **Whole-page bilingual view**: turn it on with Alt+Q, the toolbar button, the right-click menu or the floating button on the page. Paragraphs are translated as you scroll to them.
- **Web e-book readers**: read paragraph by paragraph in web-based readers.
- **Selection translation**: select text and click the translate button (or press Alt+S) to see the translation in a small box, optionally from several services side by side.
- **Hover translation**: hold the left Ctrl key and point at a paragraph.
- **Input-box translation**: press Alt+I in a text box. Password fields are never sent.
- **Bilingual subtitles for YouTube™**: turn on captions to see both languages, with optional AI sentence segmentation.
- **Site rules, display styles, favorite words and keyboard shortcuts.**
- **Optional sync** through your own WebDAV or other server; data is encrypted in your browser before upload.

## Translation services

OpenAI, Claude, Gemini, DeepSeek, OpenRouter, Azure AI, Cloudflare AI, DeepL, DeepLX, Ollama, Chrome's built-in AI and more, plus compatible services you host yourself. OpenAI is the default and needs your own API key.

## Privacy

- The developer collects no data, runs no server that receives page content, and uses no analytics or ads.
- Text goes straight from your browser to the service you chose. API keys are stored only in your browser.
- Without a key, nothing is sent.
- Features that use services you did not choose (Google Translate when a service has no key, online dictionaries, input suggestions, subtitle word lookup) are explained the first time you open the settings page and stay off until you agree. You can change this later on the "Basic Settings" page. When Google Translate is used instead, the translation box, the Cocogo panel and the YouTube subtitle menu show which service actually translates.
- No code downloaded from the internet is ever run, and code fields in site rules or service settings are not run either.
- The translation cache stays on your computer and is deleted after 7 days by default; you can change this to 30 or 90 days in the settings.

See the full [privacy policy](https://gaopei0924.github.io/cocogo-rules/privacy.html).

## Install

- [Install from the Chrome Web Store](https://chromewebstore.google.com/detail/cocogo/oeafhcjagkjibcijbhppcjagfpcehddd). It updates automatically.
- Build it yourself: see the next section.

## Build from source

You need Node.js and pnpm (built with Node.js 25 and pnpm 10 in December 2026).

```sh
git clone https://github.com/gaopei0924/cocogo.git
cd cocogo
pnpm install
pnpm build:chrome   # output in build/chrome
```

Open `chrome://extensions`, turn on "Developer mode", click "Load unpacked" and pick the `build/chrome` folder.

- Unit tests: `pnpm test`
- End-to-end tests and store screenshots: see [e2e/README.md](e2e/README.md)
- Store zip: `pnpm zip`

The repository still contains KISS Translator's build scripts for Firefox, Edge, Thunderbird and the userscript. Cocogo currently ships and tests the Chrome version only.

## Differences from KISS Translator

See [CHANGELOG.md](CHANGELOG.md) and [NOTICE](NOTICE) for the full list. The main ones:

- New name and logo; Traditional Chinese (Taiwan) by default.
- Features that run code were removed (the Sval interpreter and the hooks in site rules and service settings), as the Chrome Web Store requires.
- Third-party services are explained and need your consent first; without a key, nothing is sent.
- Web pages cannot trigger Cocogo themselves; imported, synced and subscribed data is checked before use.
- Better bilingual reading in web e-book readers.

## License

GPL-3.0, see [LICENSE](LICENSE). The original copyright and the list of changes are in [NOTICE](NOTICE); third-party licenses are in `public/THIRD-PARTY-LICENSES.txt`.

## Contact

- Issues: [GitHub Issues](https://github.com/gaopei0924/cocogo/issues)
- Email: support@wowgaopei.com

## Trademarks

Google Translate and YouTube are trademarks of Google LLC. Other trademarks belong to their respective owners. Cocogo is not affiliated with, endorsed by or sponsored by any of these companies.
