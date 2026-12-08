"""把 A1_phone_helper_safe.png 裁成 App 图标。

做法：
  1. 找出中间那个圆角方形的外接矩形（白边是安全区，四周一律砍掉）
  2. 从四条边做 flood fill，把**和边缘连通**的白色变透明
     —— 只打掉圆角外面的白，不会碰角色身上的白（那些被蓝底包住、不和边缘连通）
  3. 取圆角方形内部偏上的一条带子，算背景色（自适应图标的 background 用它，接缝才看不出来）
  4. 生成各密度的 ic_launcher / ic_launcher_round / ic_launcher_foreground

输出目录就是 app-android/app/src/main/res/mipmap-*
"""

from collections import deque
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(r"D:\dsh--vibeCD")
# 用**没有白边**的那张高清原图（1536×1536，作品铺满整张画布）。
# 为什么要它而不是 *_safe.png：safe 版是把这张缩小到 600 再垫白边的产物，
# 那一步在"作品边缘/白底"交界处留下了噪声，缩到 48px 会变成一圈脏边（实测）。
SRC = ROOT / "tools" / "icon" / "A1_phone_helper.png"
# 圆角半径从 safe 版里量（那里才有真正的圆角），量不到就用 22%
SAFE = ROOT / "tools" / "icon" / "A1_phone_helper_safe.png"
RES = ROOT / "app-android" / "app" / "src" / "main" / "res"
MASTER = ROOT / "tools" / "icon" / "icon_master.png"

# 白边判定：三个通道都 >= WHITE，就算是"背景白"
WHITE = 242


def find_art_bbox(img: Image.Image) -> tuple[int, int, int, int]:
    """中间艺术字（圆角方形）的外接矩形。"""
    px = img.load()
    w, h = img.size
    minx, miny, maxx, maxy = w, h, -1, -1
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a == 0:
                continue
            if r < WHITE or g < WHITE or b < WHITE:
                if x < minx:
                    minx = x
                if y < miny:
                    miny = y
                if x > maxx:
                    maxx = x
                if y > maxy:
                    maxy = y
    if maxx < 0:
        raise SystemExit("没找到非白区域")
    return minx, miny, maxx + 1, maxy + 1


def knock_out_white(art: Image.Image) -> Image.Image:
    """从四条边 flood fill，把连通的白色变透明（保留角色身上的白）。"""
    px = art.load()
    w, h = art.size
    seen = bytearray(w * h)
    q = deque()

    def is_white(x: int, y: int) -> bool:
        r, g, b, a = px[x, y]
        return a > 0 and r >= WHITE and g >= WHITE and b >= WHITE

    for x in range(w):
        for y in (0, h - 1):
            if is_white(x, y):
                q.append((x, y))
                seen[y * w + x] = 1
    for y in range(h):
        for x in (0, w - 1):
            if is_white(x, y):
                q.append((x, y))
                seen[y * w + x] = 1

    while q:
        x, y = q.popleft()
        r, g, b, _ = px[x, y]
        px[x, y] = (r, g, b, 0)
        for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            if 0 <= nx < w and 0 <= ny < h and not seen[ny * w + nx] and is_white(nx, ny):
                seen[ny * w + nx] = 1
                q.append((nx, ny))

    # 抠掉之后边缘还留着 1px 的残留白（原图在"白底→作品"交界处本就有噪声），
    # 缩到 48px 时会变成一圈脏边。做法：alpha 内缩 1px 再微模糊，边缘就干净了。
    a = art.getchannel("A").filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(0.6))
    art.putalpha(a)
    return art


def sample_bg(art: Image.Image) -> tuple[int, int, int]:
    """取圆角方形内部偏上的一条带子算背景色（那里一定是纯背景）。"""
    w, h = art.size
    y = int(h * 0.06)
    vals = []
    for x in range(int(w * 0.2), int(w * 0.8)):
        r, g, b, a = art.getpixel((x, y))
        if a > 0:
            vals.append((r, g, b))
    vals.sort(key=lambda t: t[0] + t[1] + t[2])
    return vals[len(vals) // 2] if vals else (125, 156, 189)


def circle_mask(size: int) -> Image.Image:
    """抗锯齿的圆形遮罩（画 4 倍再缩）。"""
    s = size * 4
    m = Image.new("L", (s, s), 0)
    ImageDraw.Draw(m).ellipse((0, 0, s - 1, s - 1), fill=255)
    return m.resize((size, size), Image.LANCZOS)


def measure_radius() -> float:
    """从 safe 版量出圆角半径（占边长的比例）—— 只有那一版有真圆角。"""
    try:
        im = Image.open(SAFE).convert("RGBA")
        px = im.load()
        w, h = im.size
        minx, miny, maxx, maxy = w, h, -1, -1
        for y in range(h):
            for x in range(w):
                r, g, b, a = px[x, y]
                if a > 0 and (r < WHITE or g < WHITE or b < WHITE):
                    minx = min(minx, x)
                    miny = min(miny, y)
                    maxx = max(maxx, x)
                    maxy = max(maxy, y)
        side = maxx - minx
        y = miny
        for x in range(minx, maxx):
            r, g, b, a = px[x, y]
            if a > 0 and (r < WHITE or g < WHITE or b < WHITE):
                return (x - minx) / side
    except Exception as e:  # noqa: BLE001
        print(f"  量圆角失败（{e}），按 22% 处理")
    return 0.22


def round_corners(art: Image.Image, ratio: float) -> Image.Image:
    """给铺满画布的作品加圆角（抗锯齿）。"""
    side = art.width
    r = max(1, round(side * ratio))
    s = side * 4
    m = Image.new("L", (s, s), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, s - 1, s - 1), radius=r * 4, fill=255)
    m = m.resize((side, side), Image.LANCZOS)
    out = art.copy()
    out.putalpha(m)
    return out


def main() -> None:
    img = Image.open(SRC).convert("RGBA")
    bbox = find_art_bbox(img)
    art = img.crop(bbox)
    # 原图没有白边（蓝底铺满），所以不用抠白，直接自己加圆角就行
    ratio = measure_radius()
    art = round_corners(art, ratio)
    bg = sample_bg(art)
    print(f"原图 {img.size}，作品 {bbox[0]},{bbox[1]} - {bbox[2]},{bbox[3]} → {art.size}")
    print(f"圆角半径 = 边长的 {ratio:.1%}；背景色采样 = rgb{bg}  (#{bg[0]:02X}{bg[1]:02X}{bg[2]:02X})")

    # 主图（裁掉白边、圆角外透明），留一份给以后用
    art.save(MASTER)
    print(f"已保存主图 {MASTER}（{MASTER.stat().st_size:,} 字节）")

    # 传统图标：48/72/96/144/192
    for dpi, size in [
        ("mdpi", 48),
        ("hdpi", 72),
        ("xhdpi", 96),
        ("xxhdpi", 144),
        ("xxxhdpi", 192),
    ]:
        d = RES / f"mipmap-{dpi}"
        sq = art.resize((size, size), Image.LANCZOS)
        sq.save(d / "ic_launcher.png")

        # 圆形图标：先用背景色铺满，再把艺术图贴上去，最后套圆形遮罩 ——
        # 否则艺术图自己的圆角会在圆的四个斜角处露出透明缺口。
        rnd = Image.new("RGBA", (size, size), (*bg, 255))
        rnd.paste(sq, (0, 0), sq)
        rnd.putalpha(circle_mask(size))
        rnd.save(d / "ic_launcher_round.png")

        print(f"  mipmap-{dpi}: ic_launcher {size}x{size} + round（圆内已用背景色补满）")

    # 自适应前景（按现有约定：xhdpi 216 / xxhdpi 324 / xxxhdpi 432，即 108dp）
    for dpi, canvas in [("xhdpi", 216), ("xxhdpi", 324), ("xxxhdpi", 432)]:
        fg = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
        inner = round(canvas * 0.72)
        piece = art.resize((inner, inner), Image.LANCZOS)
        off = (canvas - inner) // 2
        fg.paste(piece, (off, off), piece)
        fg.save(RES / f"mipmap-{dpi}" / "ic_launcher_foreground.png")
        print(f"  mipmap-{dpi}: foreground {canvas}x{canvas}（艺术 72% = {inner}）")

    print(f"\n把 values/colors.xml 里的 ic_launcher_background 改成 #{bg[0]:02X}{bg[1]:02X}{bg[2]:02X}")


if __name__ == "__main__":
    main()
