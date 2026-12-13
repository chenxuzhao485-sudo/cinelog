import base64, io, os
from PIL import Image

SRC = r"C:\Users\Zhao Chenxu\.dsh\attachments\v1\objects\52\5220f7e8d2c2dcf353657008557ff3f8580bd52c43164c84c3fd32933de2d2f2"
OUT = r"C:\Users\Zhao Chenxu\Documents\deepseek-harness\default-workspace\cinelog\assets"

os.makedirs(OUT, exist_ok=True)

img = Image.open(SRC).convert("L")
# 原图：白底 + 黑色图形。做成「白色图形 + 透明底」
alpha = img.point(lambda v: 255 - v)
mask = alpha.point(lambda v: 0 if v < 24 else v)  # 压掉纸面噪点
box = mask.getbbox()
mask = mask.crop(box)

w, h = mask.size
side = max(w, h)
pad = int(side * 0.06)
canvas = Image.new("L", (side + pad * 2, side + pad * 2), 0)
canvas.paste(mask, ((side - w) // 2 + pad, (side - h) // 2 + pad))

white = Image.new("RGBA", canvas.size, (255, 255, 255, 0))
white.putalpha(canvas)

results = {}
for size in (96, 256):
    im = white.resize((size, size), Image.LANCZOS)
    path = os.path.join(OUT, f"logo-{size}.png")
    im.save(path, optimize=True)
    with open(path, "rb") as f:
        b64 = base64.b64encode(f.read()).decode()
    results[size] = (len(b64), b64, path)

for size, (n, _, p) in results.items():
    print(f"{size}px -> {p}  base64={n} chars")

with open(os.path.join(OUT, "logo96.b64"), "w", encoding="ascii") as f:
    f.write(results[96][1])
with open(os.path.join(OUT, "logo256.b64"), "w", encoding="ascii") as f:
    f.write(results[256][1])
print("done")
