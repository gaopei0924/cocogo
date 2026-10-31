#!/usr/bin/env python3
"""把 Inter 可變字型裁成 Cocogo 介面用的 Latin 子集，輸出 public/fonts/InterVariable-latin.woff2。

來源字型
  - Inter 4.001（name 表版本 "Version 4.001;git-66647c0bb"），
    Copyright 2020 The Inter Project Authors，SIL Open Font License 1.1。
  - 上游專案：https://github.com/rsms/inter
  - 實際使用的檔案：Google Fonts 的 Inter 字族下載包（https://fonts.google.com/specimen/Inter）
    裡的 Inter-VariableFont_opsz,wght.ttf，874,708 bytes，SHA-256 見 SOURCE_SHA256。
  - 同一版本也收在 google/fonts 的 commit e1d6480102fed30739fead0faee463101f892c8f
    （ofl/inter/Inter[opsz,wght].ttf），但那份是另一次打包（876,576 bytes），位元組不同、雜湊對不上。

裁切方式
  - opsz 固定在 14（內文光學尺寸），wght 保留 400–700（介面實際用到的字重）。
  - 只留 Google Fonts「latin」子集的字元，範圍與 src/hooks/Theme.js 的 unicode-range 相同。
  - 保留 kern 與常用 OpenType 特性；name 表不改（OFL 沒有宣告保留字型名稱）。
  - head.modified 沿用來源字型，不寫入建置當下的時間，輸出才可重現。

用法
  python3 src/scripts/fonts/make_inter_subset.py <來源 ttf> [輸出 woff2]

  需要 fontTools 與 brotli（pip install fonttools brotli）。用 fontTools 4.60.2、brotli 1.2.0
  重建時，輸出與 repo 裡的檔案逐位元相同（OUTPUT_SHA256）；其他 brotli 版本壓出來的位元組
  可能不同，字型內容仍相同。
  換來源字型時加 --allow-other-source，並一起更新 SOURCE_SHA256、OUTPUT_SHA256 與
  public/THIRD-PARTY-LICENSES.txt 的 Inter 條目（src/hooks/Theme.test.js 會檢查這三者一致）。
"""
from __future__ import annotations

import argparse
import hashlib
import os
import sys
import tempfile

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

SOURCE_SHA256 = "0be2399ea925f1f83ff974764761da9860ec50742ed29a5d4c1ffd0c5c7ac3a8"
OUTPUT_SHA256 = "3401495eecba40527a3078992b883b8d8c51433a878defa374db6a1968fdcf7f"

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
DEFAULT_OUTPUT = os.path.join(REPO_ROOT, "public", "fonts", "InterVariable-latin.woff2")

# Google Fonts「latin」子集；與 src/hooks/Theme.js 的 BRAND_FONT_UNICODE_RANGE 相同
LATIN_UNICODES = (
    "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,"
    "U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,"
    "U+2212,U+2215,U+FEFF,U+FFFD"
)
AXIS_LIMITS = {"opsz": 14, "wght": (400, 700)}
LAYOUT_FEATURES = ["kern", "liga", "calt", "ccmp", "locl", "mark", "mkmk", "tnum", "case"]


def sha256_of(path: str) -> str:
    """回傳檔案的 SHA-256（十六進位小寫）"""
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            digest.update(chunk)
    return digest.hexdigest()


def subset_options() -> subset.Options:
    """子集參數：woff2、保留所有 name 記錄、不留 hinting"""
    opts = subset.Options()
    opts.flavor = "woff2"
    opts.layout_features = LAYOUT_FEATURES
    opts.name_IDs = ["*"]
    opts.name_languages = ["*"]
    opts.notdef_outline = True
    opts.hinting = False
    opts.desubroutinize = True
    return opts


def build_subset(src: str, dst: str) -> None:
    """固定軸向、裁成 Latin 子集並存成 woff2"""
    source_modified = TTFont(src)["head"].modified
    instance = instancer.instantiateVariableFont(
        TTFont(src), AXIS_LIMITS, updateFontNames=False
    )
    with tempfile.TemporaryDirectory() as tmp_dir:
        # 先存成中間檔再重讀，避免 instancer 產生的 lazy 表在子集時缺字形
        tmp_path = os.path.join(tmp_dir, "instance.ttf")
        instance.save(tmp_path)
        font = TTFont(tmp_path, recalcTimestamp=False)
        subsetter = subset.Subsetter(options=subset_options())
        subsetter.populate(unicodes=subset.parse_unicodes(LATIN_UNICODES))
        subsetter.subset(font)
        font["head"].modified = source_modified
        font.flavor = "woff2"
        font.save(dst)


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="產生 Cocogo 介面用的 Inter Latin 子集")
    parser.add_argument("source", help="Inter-VariableFont_opsz,wght.ttf 的路徑")
    parser.add_argument("output", nargs="?", default=DEFAULT_OUTPUT, help="輸出的 woff2 路徑")
    parser.add_argument(
        "--allow-other-source",
        action="store_true",
        help="來源 SHA-256 與記錄不同時仍繼續（換字型版本時使用）",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if not os.path.isfile(args.source):
        print(f"找不到來源字型：{args.source}", file=sys.stderr)
        return 2

    source_sha = sha256_of(args.source)
    if source_sha != SOURCE_SHA256 and not args.allow_other_source:
        print(
            "來源字型的 SHA-256 與記錄不同：\n"
            f"  實際 {source_sha}\n  記錄 {SOURCE_SHA256}\n"
            "確定要換來源時加 --allow-other-source，並更新 SOURCE_SHA256。",
            file=sys.stderr,
        )
        return 1

    build_subset(args.source, args.output)
    output_sha = sha256_of(args.output)
    print(f"已輸出 {args.output}")
    print(f"SHA-256 {output_sha}")
    if output_sha != OUTPUT_SHA256:
        print(
            "注意：輸出與記錄的 OUTPUT_SHA256 不同。若是刻意更新字型，請改 OUTPUT_SHA256；"
            "否則多半是 brotli 版本不同。",
            file=sys.stderr,
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
