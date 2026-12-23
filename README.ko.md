# Cocogo

[繁體中文](README.md) | [English](README.en.md) | [日本語](README.ja.md) | [한국어](README.ko.md)

Cocogo는 외국어 웹페이지를 원문 한 줄, 번역문 한 줄씩 나란히 보여 주는 Chrome 확장 프로그램입니다. 기본 번역 언어는 번체 중국어(대만)입니다.

Cocogo는 Gabe의 [KISS Translator](https://github.com/fishjar/kiss-translator)를 바탕으로 수정했으며 GPL-3.0으로 배포합니다. gaopei0924가 독립적으로 관리하며 KISS Translator의 공식 버전이 아닙니다.

## 주요 기능

- 페이지 전체 이중 언어 보기 (Alt+Q, 도구 모음 버튼, 오른쪽 클릭 메뉴, 페이지의 플로팅 버튼)
- 선택한 텍스트 번역 (번역 상자, Alt+S)
- 마우스 호버 번역 (왼쪽 Ctrl 키를 누른 채 문단에 포인터를 올리기)
- 입력란 번역 (Alt+I, 비밀번호 입력란은 보내지 않음)
- YouTube™ 이중 언어 자막
- 사이트 규칙, 번역문 스타일, 즐겨찾는 단어, 단축키, 동기화(선택)

## 개인정보

- 개발자는 어떤 데이터도 수집하지 않으며 분석이나 광고 프로그램도 없습니다.
- 번역할 텍스트는 브라우저에서 선택한 번역 서비스로 바로 전송됩니다. API 키는 브라우저에만 저장됩니다.
- API 키가 없으면 텍스트를 보내지 않습니다.
- 선택하지 않은 제3자 서비스를 쓰는 기능(키가 없을 때의 Google 번역, 온라인 사전 등)은 설정 페이지를 처음 열 때 설명하며, 동의하기 전까지 꺼져 있습니다.

자세한 내용은 [개인정보처리방침](https://gaopei0924.github.io/cocogo-rules/privacy.html)을 참고하세요.

## 설치

- [Chrome 웹 스토어에서 설치](https://chromewebstore.google.com/detail/cocogo/oeafhcjagkjibcijbhppcjagfpcehddd)(자동으로 업데이트됩니다)
- 직접 빌드하려면 아래 절차대로 `build/chrome` 폴더를 만든 다음, `chrome://extensions`에서 ‘개발자 모드’를 켜고 ‘압축해제된 확장 프로그램 로드’를 눌러 그 폴더를 선택하세요.

## 빌드

```sh
git clone https://github.com/gaopei0924/cocogo.git
cd cocogo
pnpm install
pnpm build:chrome   # build/chrome에 출력
```

## 라이선스

GPL-3.0 ([LICENSE](LICENSE)). 원 저작권 표시와 변경 사항은 [NOTICE](NOTICE)를 참고하세요.

## 연락처

- [GitHub Issues](https://github.com/gaopei0924/cocogo/issues)
- support@wowgaopei.com
