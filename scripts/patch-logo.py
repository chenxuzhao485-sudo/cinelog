import io, os, re

ROOT = r"C:\Users\Zhao Chenxu\Documents\deepseek-harness\default-workspace\cinelog"

with open(os.path.join(ROOT, "assets", "logo96.b64"), encoding="ascii") as f:
    b64_small = f.read().strip()
with open(os.path.join(ROOT, "assets", "logo256.b64"), encoding="ascii") as f:
    b64_big = f.read().strip()

# ---- styles.css：在 :root 里加一个 --logo 变量 ----
css_path = os.path.join(ROOT, "styles.css")
with open(css_path, encoding="utf-8") as f:
    css = f.read()

css = re.sub(r"  --logo: url\([^;]*\);?n?", "", css)
if "--logo:" not in css:
    css = css.replace(":root {", ':root {\n  --logo: url("data:image/png;base64,%s");' % b64_small, 1)

with open(css_path, "w", encoding="utf-8", newline="\n") as f:
    f.write(css)

# ---- index.html：favicon 换成 PNG ----
html_path = os.path.join(ROOT, "index.html")
with open(html_path, encoding="utf-8") as f:
    html = f.read()

favicon = '<link rel="icon" type="image/png" href="data:image/png;base64,%s" />' % b64_big
html = re.sub(r'<link rel="icon"[^>]*>', favicon, html, count=1)

with open(html_path, "w", encoding="utf-8", newline="\n") as f:
    f.write(html)

print("css --logo:", "--logo: url" in css)
print("favicon png:", "image/png;base64" in html)
