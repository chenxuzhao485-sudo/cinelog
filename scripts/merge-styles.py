import re, io, os

ROOT = r"C:\Users\Zhao Chenxu\Documents\deepseek-harness\default-workspace\cinelog"
html_path = os.path.join(ROOT, "index.html")
css_path = os.path.join(ROOT, "styles.css")

html = io.open(html_path, encoding="utf-8").read()
css = io.open(css_path, encoding="utf-8").read()

blocks = re.findall(r"<style>(.*?)</style>", html, flags=re.S)
print("style blocks:", len(blocks), "total KB:", round(sum(len(b) for b in blocks) / 1024, 1))

merged = [css.rstrip(), ""]
for i, body in enumerate(blocks, 1):
    merged.append(f"/* ===== 从 index.html 内联块 {i} 合并过来（保持在后，覆盖顺序不变） ===== */")
    merged.append(body.strip())
merged.append("")

new_css = "\n".join(merged)
# 去掉所有 style 块，保留换行
new_html = re.sub(r"<style>.*?</style>", "", html, flags=re.S)

io.open(css_path, "w", encoding="utf-8", newline="\n").write(new_css)
io.open(html_path, "w", encoding="utf-8", newline="\n").write(new_html)

print("css KB:", round(len(new_css.encode()) / 1024, 1))
print("html KB:", round(len(new_html.encode()) / 1024, 1))
print("braces:", new_css.count("{"), new_css.count("}"))
