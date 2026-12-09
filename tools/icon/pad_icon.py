"""
给吉祥物图标加安全边距：
- 白底画布；原图缩到中间安全区，裁成圆角方直接贴上；
- 四周匀出白边，圆/方裁切都不切到主体，不留双层边框接缝。

用法: venv310 python tools/icon/pad_icon.py <src.png> <dst.png>
"""
import os
import sys
from PIL import Image, ImageDraw

S = 1024
ART = 600           # 内部作品边长（安全区）
RADIUS = 170        # 作品圆角


def rounded_mask(size, radius):
    m = Image.new("L", (size, size), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return m


def main():
    src, dst = sys.argv[1], sys.argv[2]
    art = Image.open(src).convert("RGBA").resize((ART, ART), Image.LANCZOS)

    canvas = Image.new("RGBA", (S, S), (255, 255, 255, 255))
    mask = rounded_mask(ART, RADIUS)
    off = (S - ART) // 2
    canvas.paste(art, (off, off), mask)

    canvas.convert("RGB").save(dst)
    print("saved", dst, "margin", (S - ART) // 2)


if __name__ == "__main__":
    main()
