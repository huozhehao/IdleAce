from pathlib import Path
import re

from docx import Document
from docx.enum.section import WD_SECTION_START
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor


ROOT = Path(r"D:\cusor_project\IdleAce3.0-latest")
MD_PATH = ROOT / "IdleAce测试报告.md"
OUT_PATH = ROOT / "以逸待考IdleAce测试报告.docx"
SCREENSHOT_DIR = ROOT / "测试报告截图"


ACCENT = "1F4E79"
ACCENT_DARK = "17365D"
HEADER_FILL = "EAF2F8"
BORDER = "B7C9DD"
LIGHT_FILL = "F6F8FB"


def set_cell_shading(cell, fill):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = tc_pr.find(qn("w:shd"))
    if shd is None:
        shd = OxmlElement("w:shd")
        tc_pr.append(shd)
    shd.set(qn("w:fill"), fill)


def set_cell_border(cell, color=BORDER, size="6"):
    tc = cell._tc
    tc_pr = tc.get_or_add_tcPr()
    borders = tc_pr.first_child_found_in("w:tcBorders")
    if borders is None:
        borders = OxmlElement("w:tcBorders")
        tc_pr.append(borders)
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        tag = f"w:{edge}"
        elem = borders.find(qn(tag))
        if elem is None:
            elem = OxmlElement(tag)
            borders.append(elem)
        elem.set(qn("w:val"), "single")
        elem.set(qn("w:sz"), size)
        elem.set(qn("w:space"), "0")
        elem.set(qn("w:color"), color)


def set_cell_margins(cell, top=80, start=120, bottom=80, end=120):
    tc_pr = cell._tc.get_or_add_tcPr()
    tc_mar = tc_pr.first_child_found_in("w:tcMar")
    if tc_mar is None:
        tc_mar = OxmlElement("w:tcMar")
        tc_pr.append(tc_mar)
    for m, v in {"top": top, "start": start, "bottom": bottom, "end": end}.items():
        node = tc_mar.find(qn(f"w:{m}"))
        if node is None:
            node = OxmlElement(f"w:{m}")
            tc_mar.append(node)
        node.set(qn("w:w"), str(v))
        node.set(qn("w:type"), "dxa")


def set_table_width(table, widths_cm):
    table.autofit = False
    for row in table.rows:
        for idx, width in enumerate(widths_cm):
            if idx < len(row.cells):
                row.cells[idx].width = Cm(width)


def set_run_font(run, size=None, bold=None, color=None, name="Microsoft YaHei"):
    run.font.name = name
    run._element.rPr.rFonts.set(qn("w:eastAsia"), name)
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.bold = bold
    if color is not None:
        run.font.color.rgb = RGBColor.from_string(color)


def style_paragraph(paragraph, size=10.5, color="222222", before=0, after=6, line=1.15):
    fmt = paragraph.paragraph_format
    fmt.space_before = Pt(before)
    fmt.space_after = Pt(after)
    fmt.line_spacing = line
    for run in paragraph.runs:
        set_run_font(run, size=size, color=color)


def add_heading(doc, text, level):
    p = doc.add_paragraph()
    p.style = f"Heading {min(level, 3)}"
    run = p.add_run(text)
    if level == 1:
        set_run_font(run, size=17, bold=True, color=ACCENT_DARK)
        p.paragraph_format.space_before = Pt(14)
        p.paragraph_format.space_after = Pt(8)
    elif level == 2:
        set_run_font(run, size=14, bold=True, color=ACCENT)
        p.paragraph_format.space_before = Pt(12)
        p.paragraph_format.space_after = Pt(6)
    else:
        set_run_font(run, size=12, bold=True, color=ACCENT)
        p.paragraph_format.space_before = Pt(8)
        p.paragraph_format.space_after = Pt(4)
    return p


def add_bullet(doc, text, indent_level=0):
    p = doc.add_paragraph(style="List Bullet")
    p.paragraph_format.left_indent = Cm(0.65 + indent_level * 0.35)
    p.paragraph_format.first_line_indent = Cm(-0.25)
    p.paragraph_format.space_after = Pt(4)
    run = p.add_run(text)
    set_run_font(run, size=10.5, color="222222")
    return p


def add_code_block(doc, code):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(4)
    p.paragraph_format.space_after = Pt(8)
    for line in code.splitlines():
        r = p.add_run(line + "\n")
        set_run_font(r, size=9.5, name="Consolas", color="333333")


def add_markdown_table(doc, rows):
    headers = [c.strip() for c in rows[0]]
    data = [[c.strip() for c in r] for r in rows[1:]]
    table = doc.add_table(rows=1, cols=len(headers))
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.style = "Table Grid"

    hdr_cells = table.rows[0].cells
    for i, h in enumerate(headers):
        hdr_cells[i].text = h
        set_cell_shading(hdr_cells[i], HEADER_FILL)
        set_cell_border(hdr_cells[i])
        set_cell_margins(hdr_cells[i])
        hdr_cells[i].vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
        for p in hdr_cells[i].paragraphs:
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            for r in p.runs:
                set_run_font(r, size=9, bold=True, color=ACCENT_DARK)

    for row_data in data:
        cells = table.add_row().cells
        for i, value in enumerate(row_data):
            cells[i].text = value
            set_cell_border(cells[i])
            set_cell_margins(cells[i])
            cells[i].vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            if i == len(row_data) - 1 and value in ("通过", "0", "16"):
                set_cell_shading(cells[i], "F0FFF4")
            for p in cells[i].paragraphs:
                p.alignment = WD_ALIGN_PARAGRAPH.CENTER if len(value) <= 8 else WD_ALIGN_PARAGRAPH.LEFT
                for r in p.runs:
                    set_run_font(r, size=8.5, color="222222")

    n = len(headers)
    if n == 2:
        widths = [3.2, 12.0]
    elif n == 3:
        widths = [3.0, 6.0, 6.2]
    elif n == 4:
        widths = [2.0, 5.2, 5.2, 2.8]
    elif n == 5:
        widths = [1.7, 3.2, 4.8, 4.8, 1.8]
    else:
        widths = [15.2 / n] * n
    set_table_width(table, widths)
    doc.add_paragraph()
    return table


def add_image(doc, image_path, caption=None, max_width_cm=14.8):
    if not image_path.exists():
        return False
    if caption:
        cp = doc.add_paragraph()
        cp.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = cp.add_run(caption)
        set_run_font(run, size=10, bold=True, color=ACCENT_DARK)
        cp.paragraph_format.space_before = Pt(6)
        cp.paragraph_format.space_after = Pt(4)
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run()
    try:
        run.add_picture(str(image_path), width=Cm(max_width_cm))
    except Exception:
        return False
    p.paragraph_format.space_after = Pt(10)
    return True


def parse_markdown_table(lines, start):
    rows = []
    i = start
    while i < len(lines) and lines[i].strip().startswith("|") and lines[i].strip().endswith("|"):
        line = lines[i].strip()
        if re.match(r"^\|\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$", line):
            i += 1
            continue
        cells = [c.strip() for c in line.strip("|").split("|")]
        rows.append(cells)
        i += 1
    return rows, i


def add_front_matter(doc):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(120)
    r = p.add_run("以逸待考 IdleAce")
    set_run_font(r, size=28, bold=True, color=ACCENT_DARK)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run("测试报告")
    set_run_font(r, size=22, bold=True, color=ACCENT)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(24)
    r = p.add_run("程序设计基础实训 · 课程项目")
    set_run_font(r, size=13, color="666666")

    meta = [
        ("项目名称", "以逸待考 IdleAce"),
        ("小组", "下一组"),
        ("成员", "黄正豪、王德祥"),
        ("文档类型", "测试报告"),
    ]
    table = doc.add_table(rows=len(meta), cols=2)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.style = "Table Grid"
    for row, (k, v) in zip(table.rows, meta):
        row.cells[0].text = k
        row.cells[1].text = v
        set_cell_shading(row.cells[0], HEADER_FILL)
        for cell in row.cells:
            set_cell_border(cell)
            set_cell_margins(cell, top=100, bottom=100)
            for para in cell.paragraphs:
                for run in para.runs:
                    set_run_font(run, size=10.5, bold=(cell is row.cells[0]), color="222222")
    set_table_width(table, [4, 8])
    doc.add_page_break()


def build_docx():
    doc = Document()
    section = doc.sections[0]
    section.top_margin = Cm(2.4)
    section.bottom_margin = Cm(2.2)
    section.left_margin = Cm(2.4)
    section.right_margin = Cm(2.4)

    styles = doc.styles
    normal = styles["Normal"]
    normal.font.name = "Microsoft YaHei"
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
    normal.font.size = Pt(10.5)

    add_front_matter(doc)

    md = MD_PATH.read_text(encoding="utf-8")
    lines = md.splitlines()
    i = 0
    in_code = False
    code_lines = []

    while i < len(lines):
        line = lines[i]
        stripped = line.strip()

        if stripped.startswith("```"):
            if not in_code:
                in_code = True
                code_lines = []
            else:
                add_code_block(doc, "\n".join(code_lines))
                in_code = False
            i += 1
            continue
        if in_code:
            code_lines.append(line)
            i += 1
            continue

        if not stripped:
            i += 1
            continue

        if stripped.startswith("#"):
            level = len(stripped) - len(stripped.lstrip("#"))
            text = stripped[level:].strip()
            if text == "以逸待考 IdleAce 测试报告":
                i += 1
                continue
            add_heading(doc, text, min(level, 3))
            i += 1
            continue

        if stripped.startswith("|") and i + 1 < len(lines) and re.match(r"^\|\s*:?-{3,}", lines[i + 1].strip()):
            rows, i = parse_markdown_table(lines, i)
            add_markdown_table(doc, rows)
            continue

        img_match = re.match(r"!\[(.*?)\]\((.*?)\)", stripped)
        if img_match:
            caption, rel = img_match.groups()
            img_path = (ROOT / rel).resolve()
            add_image(doc, Path(img_path), caption=caption, max_width_cm=14.5)
            i += 1
            continue

        bullet_match = re.match(r"^[-•]\s+(.*)", stripped)
        if bullet_match:
            add_bullet(doc, bullet_match.group(1))
            i += 1
            continue

        p = doc.add_paragraph()
        run = p.add_run(stripped)
        set_run_font(run, size=10.5, color="222222")
        style_paragraph(p)
        i += 1

    # Append all screenshots in the dedicated proof folder, without duplicating the already embedded npm image.
    screenshot_files = sorted(
        [p for p in SCREENSHOT_DIR.iterdir() if p.suffix.lower() in {".png", ".jpg", ".jpeg"}],
        key=lambda p: (p.name != "npm-test-result.png", p.name),
    )
    embedded_names = {"npm-test-result.png"}
    extra = [p for p in screenshot_files if p.name not in embedded_names]
    if extra:
        doc.add_page_break()
        add_heading(doc, "附录：软件功能测试截图汇总", 1)
        p = doc.add_paragraph()
        r = p.add_run("以下截图来自项目测试过程，用于补充证明软件主要功能页面、测试结果和运行状态。")
        set_run_font(r, size=10.5, color="222222")
        style_paragraph(p)
        for idx, img in enumerate(extra, 1):
            add_image(doc, img, caption=f"图 {idx}：{img.stem}", max_width_cm=14.8)

    # Footer.
    for section in doc.sections:
        footer = section.footer.paragraphs[0]
        footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = footer.add_run("以逸待考 IdleAce 测试报告")
        set_run_font(run, size=9, color="777777")

    doc.save(OUT_PATH)
    print(OUT_PATH)


if __name__ == "__main__":
    build_docx()
