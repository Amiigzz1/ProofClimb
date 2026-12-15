"""Synthetic locators, malformed inputs and scope controls for local readers."""
import io
from pathlib import Path
import sqlite3
import sys
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
import knowledge_read as kr


def office(parts):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as package:
        for name, value in parts.items():
            package.writestr(name, value)
    return buf.getvalue()


class Readers(unittest.TestCase):
    def ingest(self, name, source):
        data = source.encode("utf8") if isinstance(source, str) else source
        parts, warnings = kr.read(name, data)
        self.assertEqual(warnings, [])
        return parts

    def test_line_locations_keep_blank_lines_and_unicode(self):
        lines = "\ufeffheader\r\n\r\n   عنصر"
        for ext in ("PHP", "js", "sql", "tsx"):
            self.assertEqual(self.ingest("a." + ext, lines)[1], {"at": "line:3", "text": "   عنصر"})
        self.assertEqual(self.ingest("rules.txt", lines[1:].encode("utf16"))[0]["text"], "header")

    def test_rows_keep_multiline_fields(self):
        parts = self.ingest("data.csv", 'title,code\n"One,\nTwo",01\nThree,02')
        self.assertEqual(parts[0]["row"], {"title": "One,\nTwo", "code": "01"})
        self.assertEqual(parts[1]["at"], "row:3")
        self.assertEqual(self.ingest("q.tsv", "key\tvalue\n02\tN")[0]["row"]["key"], "02")

    def test_csv_ambiguous_header_or_excess_cells(self):
        self.assertEqual(kr.read("q.csv", b"Id, id \n1,2"), ([], ["invalid-header"]))
        parts, gaps = kr.read("q.csv", b"a,b\n1\n2,3,4\n5,6")
        self.assertEqual(gaps, ["row-width"])
        self.assertEqual([p["at"] for p in parts], ["row:4"])

    def test_markdown_table_and_literal_example(self):
        parts = self.ingest("note.md", "# Table\nid | city\n--- | :---:\n42 | Nice\n"
                            "~~~\nid | city\n--- | :---:\n98 | Oslo\n~~~")
        self.assertEqual([(s["at"], s["row"]) for s in parts if "row" in s],
                         [("line:4", {"id": "42", "city": "Nice"})])

    def test_json_scope_and_escaped_keys(self):
        parts = self.ingest("event.json", '{"code":1,"a~/b":[{"state":false},{"state":null}]}')
        self.assertEqual([p["at"] for p in parts], ["pointer:", "pointer:/a~0~1b/0", "pointer:/a~0~1b/1"])
        self.assertEqual(parts[0]["row"], {"code": 1})
        self.assertIs(parts[1]["row"]["state"], False)
        self.assertIsNone(parts[2]["row"]["state"])

    def test_invalid_line_does_not_renumber_or_collapse_other_data(self):
        parts, gaps = kr.read("x.jsonl", b'{"id":1}\n{"id":3,"id":4}\n{"n":NaN}\n{"id":6}')
        self.assertEqual(gaps, ["invalid-json-row"])
        self.assertEqual([p["at"] for p in parts], ["line:1", "line:4"])
        self.assertEqual(self.ingest("x.ndjson", '{"id":4}')[0]["row"], {"id": 4})
        self.assertEqual(kr.read("x.json", b'{"id":1,"ID":2}')[0], [])
        self.assertEqual(kr.read("x.json", b'{"id":"\\ud800"}')[0], [])

    def test_captions_and_inverted_time(self):
        source = "1\n00:00:02,120 --> 00:00:03,300\nA\nB\n\n"
        other = "WEBVTT\n\n00:02.120 --> 00:03.300 align:start\nA B"
        expected = [{"at": "time:00:00:02.120-00:00:03.300", "text": "A B"}]
        self.assertEqual(self.ingest("movie.srt", source), expected)
        self.assertEqual(self.ingest("movie.vtt", other), expected)
        self.assertEqual(kr.read("movie.vtt", b"00:59.000 --> 00:01.000\nx"), ([], ["invalid-time"]))

    def test_docx_runs_and_empty_paragraphs(self):
        doc = office({"word/document.xml": '<w:document xmlns:w="urn:word"><w:p/><w:p><w:r>'
                      '<w:t>Order </w:t><w:t>42</w:t></w:r></w:p></w:document>',
                      "word/comments.xml": "<p><t>Not document text</t></p>"})
        self.assertEqual(self.ingest("file.docx", doc), [{"at": "paragraph:2", "text": "Order 42"}])

    def test_pptx_part_order_and_anchors(self):
        data = office({f"ppt/slides/slide{n}.xml": "<s><p><t>one</t></p><p><t>two</t></p></s>"
                       for n in (10, 2)})
        segments = self.ingest("file.pptx", data)
        self.assertEqual(segments[1]["at"], "slide:2:paragraph:2")
        self.assertEqual(segments[2]["at"], "slide:10:paragraph:1")

    def test_xlsx_sparse_cells_with_shared_strings(self):
        data = office({
            "xl/workbook.xml": '<b xmlns:r="urn:r"><sheet name="Notes" r:id="id1"/></b>',
            "xl/_rels/workbook.xml.rels": '<rs><r Id="id1" Target="worksheets/sheet2.xml"/></rs>',
            "xl/sharedStrings.xml": "<sst><si><t>team</t></si><si><t>West</t></si></sst>",
            "xl/worksheets/sheet2.xml": """<sheet>
<row><c r="B1" t="inlineStr"><is><t>id</t></is></c><c r="E1" t="s"><v>0</v></c></row>
<row r="7"><c r="E7" t="s"><v>1</v></c><c r="B7"><v>02</v></c></row>
<row r="8"><c r="B8"><v>03</v></c></row>
<row r="9"><c r="B9"><f>A1</f><v>old</v></c></row></sheet>"""})
        parts, warnings = kr.read("file.xlsx", data)
        self.assertEqual(warnings, ["formula-or-error-row"])
        self.assertEqual(len(parts), 2)
        self.assertEqual(parts[0]["row"], {"id": "02", "team": "West"})
        self.assertEqual(parts[0]["at"], "sheet:Notes!B7:E7")
        self.assertEqual(parts[1]["row"], {"id": "03", "team": ""})
        self.assertEqual(parts[1]["at"], "sheet:Notes!B8:E8")

    def test_zip_and_xml_limits(self):
        name = "word/document.xml"
        for parts in [{name: "<p><t>x</t></p>", "../invalid.xml": ""},
                      {name: '<!DOCTYPE t><p><t>x</t></p>'},
                      {name: "a" * 200000}]:
            records, warnings = kr.read("file.docx", office(parts))
            self.assertFalse(records)
            self.assertTrue(warnings)

    def test_database_reads_only_table_schema(self):
        if not hasattr(sqlite3.Connection, "deserialize"):
            self.assertEqual(kr.read("q.db", b"")[1], ["sqlite-deserialize-unavailable"])
            return
        db = sqlite3.connect(":memory:")
        try:
            db.execute("CREATE TABLE note (id INTEGER, body TEXT)")
            db.execute("CREATE VIEW preview AS SELECT * FROM note")
            db.execute("INSERT INTO note VALUES (1,'hidden row')")
            data = db.serialize()
        finally:
            db.close()
        parts = self.ingest("q.sqlite", data)
        self.assertEqual(parts, [{"at": "table:note", "text": "CREATE TABLE note (id INTEGER, body TEXT)"}])
        self.assertEqual(kr.read("q.db", data[:18] + b"\x02\x02" + data[20:])[0], [])

    def test_missing_pdf_dependency_and_media(self):
        with patch.object(kr, "_pdf_engine", return_value=None), patch.object(kr, "_pdf_version", return_value="none"):
            self.assertIn("pypdf-none", kr.signature())
            self.assertEqual(kr.read("a.pdf", b"%PDF"), ([], ["pdf-needs-pypdf"]))
        for name in ("a.wav", "b.mp4", "c.jpg"):
            self.assertEqual(kr.read(name, b"metadata"), ([], ["media-needs-transcript"]))

    def test_pdf_locators_and_empty_page(self):
        class Page:
            def __init__(self, text):
                self.text = text

            def extract_text(self):
                return self.text

        with patch.object(kr, "_pdf_engine") as engine:
            doc = engine.return_value.PdfReader.return_value
            doc.is_encrypted = False
            doc.pages = [Page("a\n\nb"), Page(""), Page("c")]
            records, gaps = kr.read("file.pdf", b"sample")
            self.assertEqual([p["at"] for p in records], ["page:1:line:1", "page:1:line:3", "page:3:line:1"])
            self.assertEqual(gaps, ["pdf-needs-ocr"])
            doc.is_encrypted = True
            self.assertEqual(kr.read("file.pdf", b"sample"), ([], ["encrypted-pdf"]))

    def test_unsupported_malformed_and_limits(self):
        for name in ("data.json", "data.xlsx", "data.txt", "data.unknown"):
            records, warnings = kr.read(name, b"\x00\xff")
            self.assertFalse(records)
            self.assertTrue(warnings)
        self.assertEqual(kr.read("big.txt", b"x" * (kr.MAX_BYTES + 1))[1], ["input-limit"])
        parts, gaps = kr.read("big.txt", b"ok\n" * (kr._MAX_SEGMENTS + 3))
        self.assertEqual(len(parts), kr._MAX_SEGMENTS)
        self.assertEqual(gaps, ["segment-limit"])


if __name__ == "__main__":
    unittest.main()
