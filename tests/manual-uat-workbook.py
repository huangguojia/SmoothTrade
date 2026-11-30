"""Validate the blank human UAT workbook linked from the product requirements."""

import re
import unittest
from collections import defaultdict
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile


DOCS = Path(__file__).resolve().parents[1] / "docs"
NS = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


class ManualWorkbook(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        requirements = (DOCS / "产品需求.md").read_text(encoding="utf-8")
        link = re.search(r"\[真实业务全流程验收表\]\(([^)]+)\)", requirements)
        with ZipFile(DOCS / link.group(1)) as book:
            manifest = ET.fromstring(book.read("xl/workbook.xml"))
            cls.sheets = [node.get("name") for node in manifest.findall(".//x:sheet", NS)]
            cls.pages = [ET.fromstring(book.read(f"xl/worksheets/sheet{i}.xml"))
                         for i in range(1, len(cls.sheets) + 1)]
            cls.tables = {table.get("name"): table for name in book.namelist()
                          if name.startswith("xl/tables/") and name.endswith(".xml")
                          for table in [ET.fromstring(book.read(name))]}
            shared = ET.fromstring(book.read("xl/sharedStrings.xml"))
            strings = ["".join(s.itertext()) for s in shared]
        cls.rows = {}
        for name, page in zip(cls.sheets, cls.pages):
            rows = {}
            for row in page.findall("x:sheetData/x:row", NS):
                cells = {}
                for cell in row.findall("x:c", NS):
                    col = re.match(r"[A-Z]+", cell.get("r")).group()
                    val = cell.findtext("x:v", "", NS)
                    cells[col] = strings[int(val)] if cell.get("t") == "s" else val
                rows[int(row.get("r"))] = cells
            cls.rows[name] = rows

    def test_cases_and_route_coverage(self):
        self.assertEqual(self.sheets, ["走单路线", "用例清单", "数据准备", "逐笔对账", "缺陷复测"])
        cases = [row for n, row in self.rows["用例清单"].items() if n >= 6]
        ids = [row["A"] for row in cases]
        self.assertEqual(len(ids), len(set(ids)))
        for row in cases:
            self.assertRegex(row["A"], r"^[A-Z]{2}\d{2}$")
            self.assertIn(row["C"], ("P0", "P1", "P2"))
            self.assertTrue(all(row.get(col) for col in "ABCDEFGHI"))
            self.assertEqual(row["J"], "待测")
            self.assertFalse(any(row.get(col) for col in "KLMNOP"))
        routed = set()
        for n, row in self.rows["走单路线"].items():
            if n < 6 or not row.get("D"):
                continue
            for interval in row["D"].split("、"):
                ends = interval.split("–")
                first, last = ids.index(ends[0]), ids.index(ends[-1])
                self.assertLessEqual(first, last)
                self.assertEqual(ids[first][:2], ids[last][:2])
                routed.update(ids[first:last + 1])
        self.assertEqual(routed, set(ids))
        table = self.tables["UatCases"]
        self.assertEqual(table.find("x:autoFilter", NS).get("ref"), f"A5:P{len(cases) + 5}")
        validation = self.pages[1].find(".//x:dataValidation", NS)
        self.assertEqual(validation.get("sqref"), f"J6:J{len(cases) + 5}")
        self.assertIn("不适用", validation.findtext("x:formula1", "", NS))

    def test_reconciliation_is_blank_and_balanced_across_roles(self):
        ids = {row["A"] for n, row in self.rows["用例清单"].items() if n >= 6}
        matrix = defaultdict(set)
        for n, row in self.rows["逐笔对账"].items():
            if n < 6:
                continue
            self.assertIn(row["A"], ids)
            self.assertFalse(any(row.get(col) for col in "GHIL"))
            diff = self.pages[3].findtext(f".//x:c[@r='J{n}']/x:f", "", NS)
            outcome = self.pages[3].findtext(f".//x:c[@r='K{n}']/x:f", "", NS)
            self.assertIn(f"ROUND(I{n}-H{n},2)", diff)
            self.assertIn(f"COUNT(H{n}:I{n})<2", outcome)
            self.assertIn("待录", outcome)
            if row["C"] in {"净已付款", "剩余应付款", "已确认到账"}:
                matrix[(row["A"], row["B"])].add((row["C"], row["D"]))
        expected = {(metric, role) for metric in ("净已付款", "剩余应付款", "已确认到账")
                    for role in ("供应商", "运营", "财务")}
        self.assertTrue({"SS07", "SS08", "SS10", "SS12", "SS13", "SS14"} <=
                        {case for case, _ in matrix})
        for participants in matrix.values():
            self.assertEqual(participants, expected)


if __name__ == "__main__":
    unittest.main()
