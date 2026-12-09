# -*- coding: utf-8 -*-
"""
文档抽取测试用的**真实样例**生成器（跑一次，产物签进仓库）：
  & <python> _test/fixtures/make-fixtures.py

为什么要有这个脚本：断言与真浏览器 E2E 必须吃**真文件**（python-docx / python-pptx /
openpyxl 生成的 OOXML、zipfile 生成的两种压缩方式的包、自己按 PDF 规范写的 PDF），
不能手搓一个「名字叫 docx 的假压缩包」来骗过断言。

PDF 部分：这台机器上没有 LibreOffice / reportlab / PyMuPDF，也没有网络，
所以 PDF 由本脚本按 PDF 规范自己写（%PDF 头 + 对象 + xref + trailer，内容流 FlateDecode）。
覆盖的正是真实世界里最常见的四种形态：
  latin.pdf          Type1 + WinAnsiEncoding（英文文本层）
  cjk-gbk.pdf        Type0 + GBK-EUC-H 预定义 CMap（早年 Word 导出的中文 PDF 就是这个形态）
  cjk-tounicode.pdf  Type0 + Identity-H + ToUnicode CMap（bfchar / bfrange 都要命中）
  cid-nounicode.pdf  Type0 + Identity-H，**没有 ToUnicode** → 抽到的是字形号，必须判「不可信」
  scanned.pdf        整页只有一张图、零文本算例 → 必须判「没抽到」
"""
import io
import os
import struct
import zipfile
import zlib

from docx import Document
from docx.shared import Inches, Pt
from openpyxl import Workbook
from pptx import Presentation
from pptx.util import Inches as PInches, Pt as PPt
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
# 断言与 E2E 都靠这些唯一的哨兵串认内容，改了就等于改断言
SENTINEL_DOCX = "图书借阅规则第七款-7QX4"
SENTINEL_PDF = "QZX7-LIBRARY-RULES"
SENTINEL_CJK = "校园图书馆开放时间表"
SENTINEL_PPTX = "社团纳新宣讲要点-PPT9"
SENTINEL_XLSX = "实验成绩登记表-XL5"


def path(name):
    return os.path.join(HERE, name)


def write_bytes(name, data):
    with open(path(name), "wb") as handle:
        handle.write(data)
    print("%-28s %8d bytes" % (name, len(data)))


# ---------------------------------------------------------------- docx / pptx / xlsx

def png_bytes():
    buffer = io.BytesIO()
    Image.new("RGB", (24, 24), (30, 120, 200)).save(buffer, format="PNG")
    return buffer.getvalue()


def make_docx():
    doc = Document()
    doc.core_properties.title = '开放时间表 & 规则 <v1>"定稿"'
    doc.add_heading("校园图书馆开放时间表", level=1)
    doc.add_heading("流通服务", level=2)
    doc.add_paragraph("一层的自助借还机 7×24 小时开放，二层的流通台工作日 8:30 到 21:00。")
    doc.add_paragraph(SENTINEL_DOCX + "：每位读者最多同时借阅 15 册，借期 30 天，可续借两次。")
    para = doc.add_paragraph()
    para.add_run("数学符号也要原样读出：当 a < b 且 c > d 时，f(x) = (a & b) | (c ^ d)。")
    para.runs[0].font.size = Pt(11)
    first = doc.add_paragraph("续借有三种途径：")
    doc.add_paragraph("馆内自助机", style="List Bullet")
    doc.add_paragraph("微信公众号", style="List Bullet")
    nested = doc.add_paragraph("微信小程序", style="List Bullet 2")
    table = doc.add_table(rows=3, cols=3)
    header = ["楼层", "服务", "时间"]
    for index, text in enumerate(header):
        table.rows[0].cells[index].text = text
    table.rows[1].cells[0].text = "一层"
    table.rows[1].cells[1].text = "自助借还"
    table.rows[1].cells[2].text = "00:00-24:00"
    table.rows[2].cells[0].text = "二层"
    table.rows[2].cells[1].text = "人工流通台"
    table.rows[2].cells[2].text = "08:30-21:00"
    doc.add_picture(io.BytesIO(png_bytes()), width=Inches(0.6))
    doc.add_paragraph("（上面这张图是测试用的插图，正文里不该出现它的二进制）")
    buffer = io.BytesIO()
    doc.save(buffer)
    return buffer.getvalue()


def make_big_docx():
    doc = Document()
    doc.add_heading("超长文档截断测试", level=1)
    for index in range(220):
        doc.add_paragraph("第 %03d 段：" % index + ("这段文字用来把正文推到截断上限之上，" * 6))
    doc.add_paragraph("结尾哨兵-TAIL9Z：" + "以上段落应当被节选掉中间部分。")
    buffer = io.BytesIO()
    doc.save(buffer)
    return buffer.getvalue()


def make_escaped_docx():
    doc = Document()
    doc.add_heading("转义测试 <heading>", level=1)
    doc.add_paragraph('正文里的尖括号与 & 符号：x < 10 && y > 3，"引号" 与 『单引号』 也要原样。')
    buffer = io.BytesIO()
    doc.save(buffer)
    return buffer.getvalue()


def make_empty_docx():
    doc = Document()
    buffer = io.BytesIO()
    doc.save(buffer)
    return buffer.getvalue()


def repack(source, drop_prefix=None, stored=False, replace=None):
    """重新打包同一个 docx：stored=True 用 ZIP_STORED（不压缩），
    drop_prefix 丢掉某个条目（造「zip 合法但没有 document.xml」的包），
    replace=(old, new) 改条目名（造「两种压缩方式都读得出」的对照组）。"""
    out = io.BytesIO()
    mode = zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED
    with zipfile.ZipFile(io.BytesIO(source)) as reader:
        with zipfile.ZipFile(out, "w", mode) as writer:
            for item in reader.infolist():
                if drop_prefix and item.filename.startswith(drop_prefix):
                    continue
                data = reader.read(item.filename)
                writer.writestr(item.filename, data)
    return out.getvalue()


def make_pptx():
    prs = Presentation()
    layout = prs.slide_layouts[5]
    first = prs.slides.add_slide(layout)
    first.shapes.title.text = "社团纳新宣讲要点"
    box = first.shapes.add_textbox(PInches(1), PInches(2), PInches(6), PInches(2))
    frame = box.text_frame
    frame.text = SENTINEL_PPTX + "：面向大一新生，共 3 页。"
    second = prs.slides.add_slide(layout)
    second.shapes.title.text = "第二页：时间安排"
    body = second.shapes.add_textbox(PInches(1), PInches(2), PInches(6), PInches(3))
    frame = body.text_frame
    for line in ["周一 19:00 一号教学楼", "周三 19:00 图书馆报告厅", "周五 19:00 体育馆二楼"]:
        para = frame.add_paragraph()
        para.text = line
    third = prs.slides.add_slide(layout)
    third.shapes.title.text = "第三页：名额表"
    table = third.shapes.add_table(2, 2, PInches(1), PPt(120), PInches(4), PPt(80)).table
    table.cell(0, 0).text = "社团"
    table.cell(0, 1).text = "名额"
    table.cell(1, 0).text = "辩论队"
    table.cell(1, 1).text = "20"
    buffer = io.BytesIO()
    prs.save(buffer)
    return buffer.getvalue()


def make_xlsx():
    book = Workbook()
    sheet = book.active
    sheet.title = "成绩"
    sheet.append(["学号", "姓名", "实验一", "实验二", "总分"])
    sheet.append(["20210101", "张三", 92, 88, "=C2+D2"])
    sheet.append(["20210102", "李四", 75, 96, "=C3+D3"])
    second = book.create_sheet("说明")
    second["A1"] = SENTINEL_XLSX
    second["A2"] = "总分由实验一与实验二相加，缺考记 0 分。"
    buffer = io.BytesIO()
    book.save(buffer)
    return buffer.getvalue()


# ---------------------------------------------------------------- 手写 PDF

def pdf_string(raw):
    """PDF 字面串：把 ( ) \\ 转义成八进制（GBK 双字节里会出现这些字节，规范允许八进制）"""
    out = bytearray()
    for byte in raw:
        if byte in (0x28, 0x29, 0x5C):
            out += ("\\%03o" % byte).encode("ascii")
        elif byte in (0x0A, 0x0D, 0x09, 0x5C):
            out += b"\\%03o" % byte
        else:
            out.append(byte)
    return b"(" + bytes(out) + b")"


class Pdf:
    """最小但合规的 PDF 写入器：对象编号从 1 开始，最后写 xref 与 trailer。"""

    def __init__(self):
        self.objects = []

    def add(self, body, stream=None, compress=True):
        self.objects.append((body, stream, compress))
        return len(self.objects)

    def finish(self):
        out = bytearray()
        out += b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n"
        offsets = []
        for index, (body, stream, compress) in enumerate(self.objects, start=1):
            offsets.append(len(out))
            out += b"%d 0 obj\n" % index
            if stream is None:
                out += body + b"\nendobj\n"
                continue
            data = zlib.compress(stream) if compress else stream
            # /Length 必须写在字典内部：把 body 末尾的 >> 摘掉，补上 /Length 再合上
            head = body.rstrip()
            if not head.endswith(b">>"):
                raise ValueError("stream dict must end with >>")
            out += head[:-2].rstrip() + b" /Length %d >>\nstream\n" % len(data)
            out += data
            out += b"\nendstream\nendobj\n"
        start = len(out)
        out += b"xref\n0 %d\n" % (len(self.objects) + 1)
        out += b"0000000000 65535 f \n"
        for offset in offsets:
            out += b"%010d 00000 n \n" % offset
        out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (
            len(self.objects) + 1,
            start,
        )
        return bytes(out)


def assemble_pdf(page_bodies, extra_objects):
    """page_bodies: [(内容流, 资源字典)]；extra_objects 先注册（字体等），返回 PDF 字节"""
    pdf = Pdf()
    catalog = pdf.add(b"<< /Type /Catalog /Pages 2 0 R >>")
    pages_ref = 2
    return pdf, catalog, pages_ref, page_bodies, extra_objects


def build_pdf_with_pages(pages):
    """pages: [(资源字典, 内容流字节)] → 完整 PDF。对象顺序：Catalog, Pages, 每页(页/内容), 资源"""
    pdf = Pdf()
    # 先占位 Catalog 与 Pages，拿到编号再填内容
    catalog_id = pdf.add(b"<< /Type /Catalog /Pages 2 0 R >>")
    pages_id = pdf.add(b"")
    page_ids = []
    for resources, content in pages:
        content_id = pdf.add(b"<< /Filter /FlateDecode >>", stream=content)
        page_ids.append(
            pdf.add(
                b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 595 842] /Resources %s /Contents %d 0 R >>"
                % (pages_id, resources, content_id)
            )
        )
    kids = b" ".join(b"%d 0 R" % pid for pid in page_ids)
    pdf.objects[pages_id - 1] = (
        b"<< /Type /Pages /Count %d /Kids [%s] >>" % (len(page_ids), kids),
        None,
        True,
    )
    return pdf.finish()


def latin_pdf():
    content = b"BT /F1 12 Tf 72 760 Td "
    lines = [
        b"Campus Library Opening Hours",
        SENTINEL_PDF.encode("ascii"),
        b"Chapter 7: each reader may borrow up to 15 books for 30 days.",
        b"The self-service machines on the first floor run 24 hours.",
    ]
    for index, line in enumerate(lines):
        if index:
            content += b" 0 -18 Td"
        content += pdf_string(line) + b" Tj"
    content += b" ET"
    font_id_holder = {}

    pdf = Pdf()
    catalog_id = pdf.add(b"<< /Type /Catalog /Pages 2 0 R >>")
    pages_id = pdf.add(b"")
    font_id = pdf.add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
    content_id = pdf.add(b"<< /Filter /FlateDecode >>", stream=content)
    page_id = pdf.add(
        b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 %d 0 R >> >> /Contents %d 0 R >>"
        % (pages_id, font_id, content_id)
    )
    pdf.objects[pages_id - 1] = (b"<< /Type /Pages /Count 1 /Kids [%d 0 R] >>" % page_id, None, True)
    return pdf.finish()


def gbk_pdf():
    """Type0 + GBK-EUC-H：字符串字节就是 GBK 编码，中文要整段解回汉字"""
    lines = [SENTINEL_CJK, "自助借还机二十四小时开放，人工台八点半到二十一点。", "本馆藏书一百二十万册。"]
    encoded = [line.encode("gbk") for line in lines]
    content = b"BT /F1 14 Tf 72 760 Td "
    for index, raw in enumerate(encoded):
        if index:
            content += b" 0 -24 Td"
        content += pdf_string(raw) + b" Tj"
    content += b" ET"
    pdf = Pdf()
    pages_id = 2
    pdf.add(b"<< /Type /Catalog /Pages 2 0 R >>")
    pdf.add(b"")
    descendant = pdf.add(
        b"<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light "
        b"/CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> "
        b"/FontDescriptor << /Type /FontDescriptor /FontName /STSong-Light /Flags 4 /ItalicAngle 0 >> "
        b"/DW 1000 >>"
    )
    font_id = pdf.add(
        b"<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /GBK-EUC-H /DescendantFonts [%d 0 R] >>"
        % descendant
    )
    content_id = pdf.add(b"<< /Filter /FlateDecode >>", stream=content)
    page_id = pdf.add(
        b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 %d 0 R >> >> /Contents %d 0 R >>"
        % (pages_id, font_id, content_id)
    )
    pdf.objects[pages_id - 1] = (b"<< /Type /Pages /Count 1 /Kids [%d 0 R] >>" % page_id, None, True)
    return pdf.finish()


def to_unicode_cmap(pairs, ranges):
    """ToUnicode CMap：bfchar 一对一 + bfrange 区间（两种形态都要被解析到）"""
    out = bytearray()
    out += b"/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n"
    out += b"/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n"
    out += b"/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n"
    out += b"%d beginbfchar\n" % len(pairs)
    for code, text in pairs:
        out += b"<%04X> <%04X>\n" % (code, ord(text))
    out += b"endbfchar\n"
    if ranges:
        out += b"%d beginbfrange\n" % len(ranges)
        for low, high, dst in ranges:
            out += b"<%04X> <%04X> <%04X>\n" % (low, high, dst)
        out += b"endbfrange\n"
    out += b"endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n"
    return bytes(out)


def tounicode_pdf():
    """Type0 + Identity-H + ToUnicode：断言 bfchar / bfrange 两条映射都生效"""
    # 字形号 → 文字：0x0001..0x0004 用 bfchar，0x0010..0x0012 用 bfrange（连映 U+4E00 三'')
    pairs = [(0x0001, "图"), (0x0002, "书"), (0x0003, "借"), (0x0004, "阅")]
    ranges = [(0x0010, 0x0012, 0x4E00)]  # 一 丁 三
    codes = [0x0001, 0x0002, 0x0003, 0x0004]
    line_one = b"<" + b"".join(b"%04X" % code for code in codes) + b">"
    line_two = b"<" + b"".join(b"%04X" % code for code in [0x0010, 0x0011, 0x0012]) + b">"
    content = (
        b"BT /F1 14 Tf 72 760 Td " + line_one + b" Tj 0 -24 Td " + line_two + b" Tj ET"
    )
    cmap = to_unicode_cmap(pairs, ranges)
    pdf = Pdf()
    pages_id = 2
    pdf.add(b"<< /Type /Catalog /Pages 2 0 R >>")
    pdf.add(b"")
    tounicode_id = pdf.add(b"<< /Filter /FlateDecode /Length1 %d >>" % len(cmap), stream=cmap)
    descendant = pdf.add(
        b"<< /Type /Font /Subtype /CIDFontType2 /BaseFont /SubsetCJK "
        b"/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> "
        b"/FontDescriptor << /Type /FontDescriptor /FontName /SubsetCJK /Flags 4 /ItalicAngle 0 >> >>"
    )
    font_id = pdf.add(
        b"<< /Type /Font /Subtype /Type0 /BaseFont /SubsetCJK /Encoding /Identity-H "
        b"/DescendantFonts [%d 0 R] /ToUnicode %d 0 R >>"
        % (descendant, tounicode_id)
    )
    content_id = pdf.add(b"<< /Filter /FlateDecode >>", stream=content)
    page_id = pdf.add(
        b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 %d 0 R >> >> /Contents %d 0 R >>"
        % (pages_id, font_id, content_id)
    )
    pdf.objects[pages_id - 1] = (b"<< /Type /Pages /Count 1 /Kids [%d 0 R] >>" % page_id, None, True)
    return pdf.finish()


def cid_without_tounicode_pdf():
    """Identity-H 且**没有** ToUnicode：抽到的是字形号 → 抽取器必须判「不可信」"""
    content = b"BT /F1 14 Tf 72 760 Td <0041 0042 0043 0044> Tj ET"
    pdf = Pdf()
    pages_id = 2
    pdf.add(b"<< /Type /Catalog /Pages 2 0 R >>")
    pdf.add(b"")
    descendant = pdf.add(
        b"<< /Type /Font /Subtype /CIDFontType2 /BaseFont /SubsetNoMap "
        b"/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> "
        b"/FontDescriptor << /Type /FontDescriptor /FontName /SubsetNoMap /Flags 4 /ItalicAngle 0 >> >>"
    )
    font_id = pdf.add(
        b"<< /Type /Font /Subtype /Type0 /BaseFont /SubsetNoMap /Encoding /Identity-H /DescendantFonts [%d 0 R] >>"
        % descendant
    )
    content_id = pdf.add(b"<< /Filter /FlateDecode >>", stream=content)
    page_id = pdf.add(
        b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 %d 0 R >> >> /Contents %d 0 R >>"
        % (pages_id, font_id, content_id)
    )
    pdf.objects[pages_id - 1] = (b"<< /Type /Pages /Count 1 /Kids [%d 0 R] >>" % page_id, None, True)
    return pdf.finish()


def scanned_pdf():
    """扫描件：整页只贴一张图，零文本算例"""
    image = zlib.compress(bytes([0xFF, 0x00] * 8) * 4)
    pdf = Pdf()
    pages_id = 2
    pdf.add(b"<< /Type /Catalog /Pages 2 0 R >>")
    pdf.add(b"")
    image_id = pdf.add(
        b"<< /Type /XObject /Subtype /Image /Width 8 /Height 4 /ColorSpace /DeviceGray "
        b"/BitsPerComponent 8 /Filter /FlateDecode >>",
        stream=image,
    )
    content = b"q 595 0 0 842 0 0 cm /Im0 Do Q\n"
    content_id = pdf.add(b"<< /Filter /FlateDecode >>", stream=content)
    page_id = pdf.add(
        b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 595 842] "
        b"/Resources << /XObject << /Im0 %d 0 R >> >> /Contents %d 0 R >>"
        % (pages_id, image_id, content_id)
    )
    pdf.objects[pages_id - 1] = (b"<< /Type /Pages /Count 1 /Kids [%d 0 R] >>" % page_id, None, True)
    return pdf.finish()


def main():
    docx_bytes = make_docx()
    write_bytes("report.docx", docx_bytes)
    write_bytes("report-no-document.docx", repack(docx_bytes, drop_prefix="word/document.xml"))
    write_bytes("big.docx", make_big_docx())
    write_bytes("escaped.docx", make_escaped_docx())
    write_bytes("empty.docx", make_empty_docx())
    write_bytes("slides.pptx", make_pptx())
    write_bytes("grades.xlsx", make_xlsx())
    # ZIP_STORED 对照组：用体积最小的 xlsx 造（docx 的 stored 版要 800KB，不值得签进仓库；
    # ZIP 读法与格式无关，断言里会验「两种方式抽出完全相同的正文」）
    xlsx_bytes = make_xlsx()
    write_bytes("grades-stored.xlsx", repack(xlsx_bytes, stored=True))
    # 假 zip：magic 对但内容不是 zip 结构
    write_bytes("fake-zip.docx", b"PK\x03\x04" + b"not-a-zip-directory-structure-" * 20)
    # 老格式：OLE 复合文档的 magic（D0 CF 11 E0）
    write_bytes("legacy.doc", b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 512 + b"WordDocument")
    write_bytes("latin.pdf", latin_pdf())
    write_bytes("cjk-gbk.pdf", gbk_pdf())
    write_bytes("cjk-tounicode.pdf", tounicode_pdf())
    write_bytes("cid-nounicode.pdf", cid_without_tounicode_pdf())
    write_bytes("scanned.pdf", scanned_pdf())
    write_bytes("notes-gbk.txt", ("实验报告-" + SENTINEL_CJK + "：样品在 80 摄氏度下保持两小时。").encode("gbk"))
    write_bytes("notes-utf16.txt", b"\xff\xfe" + ("UTF-16 正文 " + SENTINEL_DOCX).encode("utf-16-le"))
    write_bytes("notes-utf16-nobom.txt", "plain ascii only, no byte order mark, one line.\n".encode("utf-16-le"))
    with open(path("manifest.txt"), "w", encoding="utf-8") as handle:
        handle.write(
            "\n".join(
                [
                    "SENTINEL_DOCX=" + SENTINEL_DOCX,
                    "SENTINEL_PDF=" + SENTINEL_PDF,
                    "SENTINEL_CJK=" + SENTINEL_CJK,
                    "SENTINEL_PPTX=" + SENTINEL_PPTX,
                    "SENTINEL_XLSX=" + SENTINEL_XLSX,
                    "TAIL=结尾哨兵-TAIL9Z",
                ]
            )
        )
    print("manifest.txt written")


main()
