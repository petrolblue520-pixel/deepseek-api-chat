"""拍照裁剪编辑器探针的测试素材生成器（只用捆绑 Python 的 Pillow，不找现成图）。

用法（项目根目录）：
  "<捆绑 python>" _shots/photo-edit-fixtures.py

产出到 _shots/fixtures/：
  orient6.jpg  存储 400x200（横向存）+ EXIF Orientation=6 -> 显示应为 200x400（竖）
  plain.jpg    1200x800、无 EXIF：四角色块 + 1px 参考线 + 左上黑块标记
  big.jpg      5000x3000、无 EXIF：同样四角色块（验长边上限）
  broken.jpg   扩展名是 .jpg、内容是垃圾字节（验「编辑失败也不许吞照片」）

色块按**显示方向**画：左上红 / 右上绿 / 左下蓝 / 右下黄，另在左上象限放一块黑（打破对称，
旋转 180 度与镜像都瞒不过采样）。方向不靠肉眼：脚本自己用 ImageOps.exif_transpose 把 EXIF
施加一遍，再到四个象限中心采样，读回的数原样打进 JSON，并由 assert 钉住。
"""
import json
import os

from PIL import Image, ImageOps

HERE = os.path.dirname(os.path.abspath(__file__))
FIXTURES = os.path.join(HERE, "fixtures")
os.makedirs(FIXTURES, exist_ok=True)

RED = (230, 40, 40)
GREEN = (40, 190, 60)
BLUE = (50, 80, 225)
YELLOW = (240, 220, 50)
BLACK = (18, 18, 18)
PALETTE = {"red": RED, "green": GREEN, "blue": BLUE, "yellow": YELLOW, "black": BLACK}
EXPECT = {"top_left": "red", "top_right": "green", "bottom_left": "blue", "bottom_right": "yellow"}


def nearest(rgb):
    """按「离哪个色最近」分类：JPEG 有 ±3 的噪声，等值比较本来就不该用（探针里同一套路）。"""
    best = "unknown"
    best_gap = None
    for name, want in PALETTE.items():
        gap = max(abs(int(rgb[0]) - want[0]), abs(int(rgb[1]) - want[1]), abs(int(rgb[2]) - want[2]))
        if best_gap is None or gap < best_gap:
            best = name
            best_gap = gap
    return best, best_gap


def draw_display(width, height, marker=True):
    """按显示方向铺四角色块 + 1px 参考线（正中央一横一竖）+ 左上黑块标记。"""
    img = Image.new("RGB", (width, height), RED)
    px = img.load()
    mid_x = width // 2
    mid_y = height // 2
    for y in range(height):
        for x in range(width):
            if x < mid_x:
                px[x, y] = RED if y < mid_y else BLUE
            else:
                px[x, y] = GREEN if y < mid_y else YELLOW
    for y in range(height):
        px[mid_x, y] = BLACK
    for x in range(width):
        px[x, mid_y] = BLACK
    if marker:
        x0, x1 = int(width * 0.06), int(width * 0.14)
        y0, y1 = int(height * 0.06), int(height * 0.14)
        for y in range(y0, y1):
            for x in range(x0, x1):
                px[x, y] = BLACK
    return img


def sample_four(img):
    """四个象限中心各取一像素（探针里的 nearest 分类与此同一套点位）。"""
    w, h = img.size
    points = {
        "top_left": (int(w * 0.25), int(h * 0.25)),
        "top_right": (int(w * 0.75), int(h * 0.25)),
        "bottom_left": (int(w * 0.25), int(h * 0.75)),
        "bottom_right": (int(w * 0.75), int(h * 0.75)),
    }
    out = {}
    for key, point in points.items():
        rgb = img.getpixel(point)
        name_of, gap = nearest(rgb)
        out[key] = {
            "rgb": [int(rgb[0]), int(rgb[1]), int(rgb[2])],
            "nearest": name_of,
            "max_channel_gap": gap,
        }
    return out


# 存储态 = 显示方向逆时针转 90 度之后的样子：红跑到左下、绿跑到左上、黄跑到右上、蓝跑到右下
EXPECT_STORED = {"top_left": "green", "top_right": "yellow", "bottom_left": "red", "bottom_right": "blue"}


def expect_corners(sampled, tag, expectation=None):
    table = expectation or EXPECT
    for key, want in table.items():
        got = sampled[key]
        assert got["nearest"] == want, (tag, key, got)
        # 最近的色还得真的近：噪声超过 8 就是素材不对（比如 subsampling 没关掉）
        assert got["max_channel_gap"] <= 8, (tag, key, got)
    return True


def save_jpeg(img, path, exif=None, quality=95):
    # exif=None 干脆不传这个关键字：Pillow 12 对 exif=None 会直接报错
    kwargs = {"format": "JPEG", "quality": quality, "subsampling": 0}
    if exif is not None:
        kwargs["exif"] = exif
    img.save(path, **kwargs)


report = {"fixtures": FIXTURES, "files": {}}
# ---------- orient6.jpg：显示 200x400 -> 逆时针 90 度得到存储的 400x200，再打 Orientation=6 ----------
display = draw_display(200, 400)
stored = display.transpose(Image.ROTATE_90)  # PIL 的 ROTATE_90 是逆时针 90 度
exif = Image.Exif()
exif[274] = 6  # 0x0112 Orientation
orient6_path = os.path.join(FIXTURES, "orient6.jpg")
save_jpeg(stored, orient6_path, exif=exif.tobytes())

back = Image.open(orient6_path)
tagged = back.getexif()
applied = ImageOps.exif_transpose(back)
report["files"]["orient6.jpg"] = {
    "bytes": os.path.getsize(orient6_path),
    "stored_size_readback": list(back.size),
    "exif_orientation_readback": tagged.get(274),
    "exif_tags_readback": sorted(int(key) for key in tagged.keys()),
    "displayed_size_after_exif": list(applied.size),
    "displayed_corners_after_exif": sample_four(applied),
    "stored_corners_no_exif": sample_four(back.convert("RGB")),
}
assert list(back.size) == [400, 200], back.size
assert tagged.get(274) == 6, tagged.get(274)
assert list(applied.size) == [200, 400], applied.size
expect_corners(report["files"]["orient6.jpg"]["displayed_corners_after_exif"], "orient6 施加 EXIF 后")
# 存储态本身（不施加 EXIF）应是「转过的」：左上是蓝不是红 —— 证明 EXIF 标签真在文件里起作用
expect_corners(report["files"]["orient6.jpg"]["stored_corners_no_exif"], "orient6 未施加 EXIF", EXPECT_STORED)
report["orient6_exif_really_rotates"] = (
    report["files"]["orient6.jpg"]["stored_corners_no_exif"]["top_left"]["nearest"] != "red"
)
assert report["orient6_exif_really_rotates"]

# ---------- plain.jpg：1200x800、无 EXIF ----------
plain = draw_display(1200, 800)
plain_path = os.path.join(FIXTURES, "plain.jpg")
save_jpeg(plain, plain_path)
back = Image.open(plain_path)
report["files"]["plain.jpg"] = {
    "bytes": os.path.getsize(plain_path),
    "stored_size_readback": list(back.size),
    "exif_orientation_readback": back.getexif().get(274),
    "exif_tags_readback": sorted(int(key) for key in back.getexif().keys()),
    "corners": sample_four(back.convert("RGB")),
}
assert list(back.size) == [1200, 800], back.size
assert back.getexif().get(274) is None, back.getexif().get(274)
expect_corners(report["files"]["plain.jpg"]["corners"], "plain")

# ---------- big.jpg：5000x3000、无 EXIF（验长边上限）----------
big = draw_display(5000, 3000)
big_path = os.path.join(FIXTURES, "big.jpg")
save_jpeg(big, big_path, quality=90)
back = Image.open(big_path)
report["files"]["big.jpg"] = {
    "bytes": os.path.getsize(big_path),
    "stored_size_readback": list(back.size),
    "exif_orientation_readback": back.getexif().get(274),
    "long_edge": max(back.size),
}
assert list(back.size) == [5000, 3000], back.size
assert max(back.size) == 5000

# ---------- broken.jpg：扩展名 image/jpeg、内容不是图 ----------
broken_path = os.path.join(FIXTURES, "broken.jpg")
junk = bytearray(b"\xff\xd8\xff\xe0\x00\x10JFIF_MUSH")
for index in range(600):
    junk.append((index * 37 + index % 11) % 256)
with open(broken_path, "wb") as handle:
    handle.write(bytes(junk))
report["files"]["broken.jpg"] = {
    "bytes": os.path.getsize(broken_path),
    "head_hex": bytes(junk[:12]).hex(),
}
try:
    Image.open(broken_path).load()
    report["files"]["broken.jpg"]["pillow_says"] = "DECODABLE"
except Exception as error:
    report["files"]["broken.jpg"]["pillow_says"] = "UNDECODABLE: " + type(error).__name__

print(json.dumps(report, ensure_ascii=False, indent=2))