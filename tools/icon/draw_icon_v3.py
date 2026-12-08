"""
App 启动图标 v3：信息密度充足的现代轻拟物风。
理念：一台手机，帮多个人签到。
对比 v2：补回环绕多人、屏内扫码框 + 二维码 + 对勾徽章、连接弧；
对比旧 source.jpg：去掉 3D 倾斜机身、玻璃反光、脏渐变和堆砌高光。

输出：
  icon_v3_1024.png  满版圆角方主图（含背景渐变/环纹）
  icon_v3_fg.png    透明底纯图形前景（手机 + 头像 + 弧）

运行：venv310 python tools/icon/draw_icon_v3.py
"""
import os
import math
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "tools", "icon")

S = 1024
CX = CY = S // 2

# 配色
BG_CENTER = (76, 155, 255)    # #4C9BFF
BG_EDGE = (22, 92, 242)       # #165CF2
WHITE = (255, 255, 255)
SCREEN = (233, 242, 255)
INK = (30, 95, 214)           # 深蓝图形
BLUE_LINE = (96, 150, 235)
GREEN = (55, 200, 113)
CYAN = (95, 208, 255)
SHADOW = (9, 38, 102, 90)


# ---------- 背景 ----------
def radial_bg(size):
    img = Image.new("RGB", (size, size), BG_EDGE)
    px = img.load()
    r = size / 2.0
    for y in range(size):
        for x in range(size):
            d = math.hypot(x - r, y - r) / r
            d = min(1.0, d)
            t = d ** 1.4
            px[x, y] = tuple(int(BG_CENTER[i] + (BG_EDGE[i] - BG_CENTER[i]) * t) for i in range(3))
    # 极淡同心环纹
    ov = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    od = ImageDraw.Draw(ov)
    for rr in (300, 400, 490):
        od.ellipse([CX - rr, CY - rr, CX + rr, CY + rr], outline=(255, 255, 255, 18), width=3)
    # 散景光点
    for (gx, gy, gr) in [(150, 180, 10), (880, 200, 7), (120, 820, 8), (900, 800, 11), (860, 520, 5)]:
        od.ellipse([gx - gr, gy - gr, gx + gr, gy + gr], fill=(255, 255, 255, 26))
    img = Image.alpha_composite(img.convert("RGBA"), ov)
    return img


def soft_shadow(size, box, radius, blur, color, dx=0, dy=10):
    """在透明层上画一块柔和投影。"""
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    x0, y0, x1, y1 = box
    d.ellipse([x0 + dx, y0 + dy, x1 + dx, y1 + dy], fill=color)
    layer = layer.filter(ImageFilter.GaussianBlur(blur))
    return layer


# ---------- 头像圆盘 ----------
def draw_avatar(base, cx, cy, r):
    # 投影
    sh = soft_shadow(S, (cx - r, cy - r, cx + r, cy + r), r, 14, SHADOW, dy=12)
    base.alpha_composite(sh)
    d = ImageDraw.Draw(base)
    # 白盘 + 细描边
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=WHITE, outline=(224, 236, 255), width=4)
    # 内部人像（深蓝），画在临时层并用圆盘裁住，避免肩探出白边
    person = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    pd = ImageDraw.Draw(person)
    head_r = r * 0.30
    hx, hy = cx, cy - r * 0.18
    pd.ellipse([hx - head_r, hy - head_r, hx + head_r, hy + head_r], fill=INK)
    body_w = r * 0.70
    pd.ellipse([cx - body_w, cy + r * 0.22, cx + body_w, cy + r * 1.02], fill=INK)
    disk = Image.new("L", (S, S), 0)
    ImageDraw.Draw(disk).ellipse([cx - r, cy - r, cx + r, cy + r], fill=255)
    base.paste(person, (0, 0), Image.composite(person, Image.new("RGBA", (S, S), (0, 0, 0, 0)), disk))
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=(224, 236, 255), width=4)


# ---------- 二维码（装饰性） ----------
def draw_qr(d, x0, y0, cell, color):
    n = 7
    # 三个定位角
    def finder(fx, fy):
        d.rectangle([fx, fy, fx + cell * 2, fy + cell * 2], outline=color, width=max(3, cell // 4))
        d.rectangle([fx + cell * 0.6, fy + cell * 0.6, fx + cell * 1.4, fy + cell * 1.4], fill=color)
    finder(x0, y0)
    finder(x0 + cell * 5, y0)
    finder(x0, y0 + cell * 5)
    # 散点方块
    dots = [(3, 0), (4, 1), (5, 2), (3, 2), (1, 3), (3, 3), (5, 3), (6, 4),
            (2, 4), (4, 5), (6, 6), (3, 6), (1, 5), (2, 6)]
    for (i, j) in dots:
        d.rectangle([x0 + i * cell + 2, y0 + j * cell + 2,
                     x0 + (i + 1) * cell - 2, y0 + (j + 1) * cell - 2], fill=color)


# ---------- 手机 ----------
def draw_phone(base):
    pw, ph = 300, 430
    px, py = CX - pw // 2, 290
    # 机身投影
    sh = soft_shadow(S, (px, py, px + pw, py + ph), 40, 22, SHADOW, dy=16)
    base.alpha_composite(sh)
    d = ImageDraw.Draw(base)
    # 机身白 + 描边
    d.rounded_rectangle([px, py, px + pw, py + ph], radius=46, fill=WHITE,
                        outline=BLUE_LINE, width=5)
    # 听筒
    d.rounded_rectangle([CX - 36, py + 30, CX + 36, py + 42], radius=6, fill=BLUE_LINE)
    # 屏幕内框
    sx0, sy0, sx1, sy1 = px + 30, py + 74, px + pw - 30, py + ph - 30
    d.rounded_rectangle([sx0, sy0, sx1, sy1], radius=28, fill=SCREEN)
    # 四角扫描框
    arm = 34
    lw = 10
    corners = [(sx0 + 18, sy0 + 18, 1, 1), (sx1 - 18, sy0 + 18, -1, 1),
               (sx0 + 18, sy1 - 18, 1, -1), (sx1 - 18, sy1 - 18, -1, -1)]
    for (cx, cy, sx, sy) in corners:
        d.line([(cx, cy + sy * arm), (cx, cy), (cx + sx * arm, cy)], fill=INK, width=lw, joint="curve")
    # 二维码
    qr_cell = 21
    qr = cell = qr_cell * 7
    qx, qy = CX - qr // 2, (sy0 + sy1) // 2 - qr // 2
    draw_qr(d, qx, qy, qr_cell, INK)
    # 中央对勾徽章（白环 + 绿底 + 白勾）
    br = 62
    d.ellipse([CX - br, (sy0 + sy1) // 2 - br, CX + br, (sy0 + sy1) // 2 + br],
              fill=GREEN, outline=WHITE, width=10)
    cyy = (sy0 + sy1) // 2
    d.line([(CX - 26, cyy + 2), (CX - 7, cyy + 22), (CX + 30, cyy - 18)],
           fill=WHITE, width=18, joint="curve")


# ---------- 连接弧 ----------
def draw_arcs(base):
    d = ImageDraw.Draw(base)
    rx, ry = 350, 330
    bbox = [CX - rx, CY - ry, CX + rx, CY + ry]
    # 6 段弧，夹在 6 个头像之间
    angles = [200, 140, 80, 20, -40, -100]  # 起点（度，Pillow 逆时针，0 点向右）
    spans = [38, 38, 38, 38, 38, 38]
    for a, sp in zip(angles, spans):
        d.arc(bbox, start=a, end=a + sp, fill=CYAN, width=16)


def avatar_positions():
    rx, ry = 350, 330
    out = []
    for deg in (90, 30, -30, -90, -150, 150):
        rad = math.radians(deg)
        out.append((CX + rx * math.cos(rad), CY - ry * math.sin(rad)))
    return out


def draw_graphics(base):
    draw_arcs(base)
    for (ax, ay) in avatar_positions():
        draw_avatar(base, ax, ay, 86)
    draw_phone(base)


def main():
    # 满版主图
    full = radial_bg(S)
    draw_graphics(full)
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=230, fill=255)
    out_full = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    out_full.paste(full, (0, 0), mask)
    out_full.save(os.path.join(OUT, "icon_v3_1024.png"))

    # 透明前景（不含背景渐变/环纹）
    fg = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    draw_graphics(fg)
    fg.save(os.path.join(OUT, "icon_v3_fg.png"))
    print("saved icon_v3_1024.png / icon_v3_fg.png")


if __name__ == "__main__":
    main()
