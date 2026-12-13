import re, io, os

ROOT = r"C:\Users\Zhao Chenxu\Documents\deepseek-harness\default-workspace\cinelog"
html_path = os.path.join(ROOT, "index.html")
css_path = os.path.join(ROOT, "styles.css")

html = io.open(html_path, encoding="utf-8").read()

# 1) favicon 的 18KB base64 换成真实文件
html = re.sub(r'<link rel="icon"[^>]*>', '<link rel="icon" type="image/png" href="/assets/icon/logo-v2.png" />', html, count=1)
html = re.sub(r'<link rel="apple-touch-icon"[^>]*>', '<link rel="apple-touch-icon" href="/assets/icon/logo-v2.png" />', html, count=1)

# 2) 删掉为对抗内联样式加的 !important 覆盖（合并后已不需要）
css = io.open(css_path, encoding="utf-8").read()
override = re.search(r"/\*[^*]*不要垫白板[^*]*\*/\s*\.brand__mark,\s*\.gate__brandmark\s*\{[^}]*\}", css, flags=re.S)
if override:
    css = css.replace(override.group(0), "")
    print("removed override block")

# 3) 直接把这些规则改成透明底
css = re.sub(r"(\.brand__mark\s*\{[^}]*?)background:\s*#fff;", r"\1background: transparent;", css, flags=re.S)
css = re.sub(r"(\.gate__brandmark\s*\{[^}]*?)background:\s*#fff;", r"\1background: transparent;", css, flags=re.S)
css = re.sub(r"(\.brand__mark\s*\{[^}]*?)padding:\s*2px;", r"\1padding: 0;", css, flags=re.S)
css = re.sub(r"(\.brand__mark\s*\{[^}]*?)border-radius:\s*6px;", r"\1border-radius: 0;", css, flags=re.S)

io.open(html_path, "w", encoding="utf-8", newline="\n").write(html)
io.open(css_path, "w", encoding="utf-8", newline="\n").write(css)

print("html KB:", round(len(html.encode()) / 1024, 1))
print("css KB:", round(len(css.encode()) / 1024, 1))
print("brand__mark #fff left:", css.count("background: #fff;"))
