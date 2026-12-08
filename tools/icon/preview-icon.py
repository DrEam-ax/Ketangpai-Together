"""拼一张图标预览：传统方图 / 传统圆图 / 自适应（按启动器遮罩的样子），
分别放在浅色和深色两种桌面上，方便一眼看出白边/缺口之类的问题。

用法: python tools/icon/preview-icon.py
"""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(r"D:\dsh--vibeCD")
RES = ROOT / "app-android" / "app" / "src" / "main" / "res"
OUT = ROOT / "tools" / "icon" / "preview_launcher.png"

BG = (125, 155, 178)
SIZE = 200


def squircle_mask(size: int) -> Image.Image:
    """近似启动器的圆角方形遮罩（自适应图标圆角半径约 24%）。"""
    s = size * 4
    m = Image.new("L", (s, s), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, s - 1, s - 1), radius=int(s * 0.24), fill=255)
    return m.resize((size, size), Image.LANCZOS)


def circle_mask(size: int) -> Image.Image:
    s = size * 4
    m = Image.new("L", (s, s), 0)
    ImageDraw.Draw(m).ellipse((0, 0, s - 1, s - 1), fill=255)
    return m.resize((size, size), Image.LANCZOS)


def adaptive() -> Image.Image:
    """背景色 + 前景（前景是 108dp 画布、内容占 72%），再套圆角方形遮罩。"""
    fg = Image.open(RES / "mipmap-xxxhdpi" / "ic_launcher_foreground.png").convert("RGBA")
    fg = fg.resize((SIZE, SIZE), Image.LANCZOS)
    canvas = Image.new("RGBA", (SIZE, SIZE), (*BG, 255))
    canvas.alpha_composite(fg)
    out = canvas.copy()
    out.putalpha(squircle_mask(SIZE))
    return out


def main() -> None:
    legacy = Image.open(RES / "mipmap-xxxhdpi" / "ic_launcher.png").convert("RGBA")
    legacy = legacy.resize((SIZE, SIZE), Image.LANCZOS)
    round_icon = Image.open(RES / "mipmap-xxxhdpi" / "ic_launcher_round.png").convert("RGBA")
    round_icon = round_icon.resize((SIZE, SIZE), Image.LANCZOS)
    adp = adaptive()

    icons = [("传统方图", legacy), ("传统圆图", round_icon), ("自适应(启动器)", adp)]
    pad, gap, label_h = 24, 24, 28
    w = pad * 2 + SIZE * 3 + gap * 2
    h = pad * 2 + (SIZE + label_h) * 2 + gap

    canvas = Image.new("RGB", (w, h), (245, 245, 245))
    d = ImageDraw.Draw(canvas)
    # 上半浅色、下半深色
    d.rectangle((0, h // 2, w, h), fill=(48, 54, 66))
    for row, back in enumerate(("light", "dark")):
        y = pad + row * (SIZE + label_h + gap)
        for col, (name, im) in enumerate(icons):
            x = pad + col * (SIZE + gap)
            canvas.paste(im, (x, y), im)
            if row == 0:
                d.text((x, y + SIZE + 6), name, fill=(40, 40, 40))
            else:
                d.text((x, y + SIZE + 6), name, fill=(200, 200, 200))

    canvas.save(OUT)
    print(f"已生成 {OUT}")


if __name__ == "__main__":
    main()
