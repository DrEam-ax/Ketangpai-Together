"""
重绘 App 启动图标（现代扁平风，去 AI 渐变/玻璃拟态堆砌）。
理念：一台手机，帮多个人签到。

输出（tools/icon/）：
  icon_v2_1024.png  满版圆角方主图（蓝底 + 图形），供传统图标 / 预览
  icon_v2_fg.png    透明底纯图形前景（供自适应图标，背景由 colors.xml 纯色铺）

运行：venv310 python tools/icon/draw_icon_v2.py
"""
import os
from PIL import Image, ImageDraw

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "tools", "icon")

S = 1024
BG_TOP = (46, 125, 255)   # #2E7DFF
BG_BOT = (22, 92, 242)    # #165CF2
WHITE = (255, 255, 255)
GREEN = (55, 200, 113)    # #37C871
LIGHT = (220, 235, 255)


def vgrad(size, top, bot):
    img = Image.new("RGB", (1, size))
    px = img.load()
    for y in range(size):
        t = y / (size - 1)
        px[0, y] = tuple(int(top[i] + (bot[i] - top[i]) * t) for i in range(3))
    return img.resize((size, size))


def rounded_mask(size, radius):
    m = Image.new("L", (size, size), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return m


def draw_person(d, cx, cy, r, fill):
    # 肩（下半圆）
    d.ellipse([cx - r, cy + r * 0.15, cx + r, cy + r * 1.35], fill=fill)
    # 头
    hr = r * 0.62
    d.ellipse([cx - hr, cy - r * 0.95, cx + hr, cy - r * 0.95 + 2 * hr], fill=fill)


def draw_graphics(d):
    """在 1024 画布上画手机 + 三人像 + 对勾（图形均落在安全区内）。"""
    # 中央手机
    pw, ph = 286, 400
    px, py = (S - pw) // 2, 280
    d.rounded_rectangle([px, py, px + pw, py + ph], radius=52, fill=WHITE)
    # 听筒条
    d.rounded_rectangle([px + pw // 2 - 34, py + 34, px + pw // 2 + 34, py + 46], radius=6, fill=LIGHT)
    # 屏幕区
    sx0, sy0, sx1, sy1 = px + 30, py + 78, px + pw - 30, py + ph - 30
    d.rounded_rectangle([sx0, sy0, sx1, sy1], radius=30, fill=LIGHT)
    # 绿圆 + 白对勾
    ccx, ccy, cr = S // 2, (sy0 + sy1) // 2, 86
    d.ellipse([ccx - cr, ccy - cr, ccx + cr, ccy + cr], fill=GREEN)
    d.line([(ccx - 38, ccy + 0), (ccx - 10, ccy + 28), (ccx + 40, ccy - 22)],
           fill=WHITE, width=26, joint="curve")
    # 三人像：两侧 + 下方
    pr = 66
    for (cx, cy) in [(250, 440), (774, 440), (512, 760)]:
        draw_person(d, cx, cy, pr, WHITE)


def main():
    # 1) 满版圆角方主图
    base = vgrad(S, BG_TOP, BG_BOT).convert("RGBA")
    d = ImageDraw.Draw(base)
    draw_graphics(d)
    mask = rounded_mask(S, 230)
    full = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    full.paste(base, (0, 0), mask)
    full.save(os.path.join(OUT, "icon_v2_1024.png"))

    # 2) 透明底纯图形前景
    fg = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    draw_graphics(ImageDraw.Draw(fg))
    fg.save(os.path.join(OUT, "icon_v2_fg.png"))

    print("saved icon_v2_1024.png / icon_v2_fg.png")


if __name__ == "__main__":
    main()
