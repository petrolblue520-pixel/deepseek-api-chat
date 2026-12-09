import os, docx
out = r"E:/work111/_________computer/code/deepseek手机版api版/_shots/_tmp-samples"
d = docx.Document()
d.add_heading("HEAD_SENTINEL_9F2K 超大文档头哨兵", level=1)
unit = "这一段的目的是让本机抽取真的花上一段时间，好观察发送前的等待上限。"
d.add_paragraph(unit * 1000000)
t = d.add_table(rows=1, cols=2)
t.rows[0].cells[0].text = "TAIL_SENTINEL_9F2K"
t.rows[0].cells[1].text = "尾哨兵：出现在全文最后"
p = os.path.join(out, "giant.docx")
d.save(p)
print("giant.docx bytes", os.path.getsize(p), "chars", len(unit) * 1000000)