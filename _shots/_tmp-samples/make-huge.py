import os, docx
out = r"E:/work111/_________computer/code/deepseek手机版api版/_shots/_tmp-samples"
os.makedirs(out, exist_ok=True)
d = docx.Document()
d.add_heading("HEAD_SENTINEL_9F2K 超大文档头哨兵", level=1)
d.add_paragraph("第一段：本文档用来制造真实的抽取耗时窗口。")
for i in range(1, 12001):
    d.add_paragraph("中间段落 %d：本机抽取需要处理这些文字，以便观察发送时抽取还没完成会发生什么。" % i)
t = d.add_table(rows=1, cols=2)
t.rows[0].cells[0].text = "TAIL_SENTINEL_9F2K"
t.rows[0].cells[1].text = "尾哨兵：出现在全文最后"
p = os.path.join(out, "huge.docx")
d.save(p)
print("huge.docx bytes", os.path.getsize(p))