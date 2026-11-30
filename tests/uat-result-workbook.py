"""Cross-check the first simulation results against the original UAT catalog and its evidence."""
from collections import Counter
from pathlib import Path
import re
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
BATCH = ROOT / "outputs" / "uat-20261130-run1"
NS = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


def read_book(path):
    with ZipFile(path) as book:
        manifest = ET.fromstring(book.read("xl/workbook.xml"))
        names = [s.get("name") for s in manifest.findall(".//x:sheet", NS)]
        xml = ET.fromstring(book.read("xl/sharedStrings.xml"))
        strings = ["".join(s.itertext()) for s in xml]
        sheets = {}
        for number, name in enumerate(names, 1):
            sheet = ET.fromstring(book.read(f"xl/worksheets/sheet{number}.xml"))
            data = {}
            for c in sheet.findall("x:sheetData/x:row/x:c", NS):
                value = c.findtext("x:v", default="", namespaces=NS)
                if c.get("t") == "s":
                    value = strings[int(value)]
                data[c.get("r")] = (value, c.findtext("x:f", default="", namespaces=NS))
            sheets[name] = data
    return sheets


class AcceptanceResult(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = read_book(next((ROOT / "outputs" / "uat-20261130-f13507a").glob("*.xlsx")))
        cls.result = read_book(BATCH / "真实业务全流程验收结果.xlsx")
        with ZipFile(BATCH / "执行证据.zip") as evidence:
            cls.logs = {name: evidence.read(name).decode("utf-8").splitlines() for name in evidence.namelist()}

    def test_all_cases_and_defects_have_evidence(self):
        self.assertEqual(list(self.source), list(self.result))
        cases = self.result["用例清单"]
        decisions = Counter()
        for row in range(6, 121):
            case_id = cases[f"A{row}"][0]
            self.assertEqual(case_id, self.source["用例清单"][f"A{row}"][0])
            for col in "JKLMNOP":
                self.assertTrue(cases[f"{col}{row}"][0], f"{case_id} {col}")
            status = cases[f"J{row}"][0]
            self.assertEqual(status, "进行中" if case_id == "FI07" else "通过")
            decisions[status] += 1
            names = [name for name in cases[f"O{row}"][0].splitlines() if not re.fullmatch(r"D\d+", name)]
            self.assertTrue(names)
            for name in names:
                self.assertIn(name, self.logs, case_id)
                self.assertTrue(any("PASS" in line or line == "exit=0" for line in self.logs[name]), name)
        self.assertEqual(decisions, {"通过": 114, "进行中": 1})
        self.assertEqual(self.result["走单路线"]["B24"][0], "114")
        self.assertEqual(self.result["走单路线"]["B23"][0], "1")
        for row in range(6, 11):
            defects = self.result["缺陷复测"]
            self.assertEqual(defects[f"A{row}"][0], f"D{row-5:02d}")
            self.assertEqual(defects[f"L{row}"][0], "已通过")
            for col in "BFGHIM":
                self.assertTrue(defects[f"{col}{row}"][0])
        for row in range(6, 23):
            self.assertTrue(self.result["数据准备"][f"F{row}"][0])

    def test_ledger_per_role_and_evidence_line(self):
        ledger = self.result["逐笔对账"]
        for row in range(6, 218):
            for col in "ABCD":
                self.assertEqual(ledger[f"{col}{row}"][0], self.source["逐笔对账"][f"{col}{row}"][0])
            self.assertIn(ledger[f"F{row}"][0], ["件", "USD"])
            self.assertTrue(ledger[f"G{row}"][0])
            expected = float(ledger[f"H{row}"][0])
            actual = float(ledger[f"I{row}"][0])
            self.assertEqual(actual, expected)
            self.assertEqual(float(ledger[f"J{row}"][0]), 0)
            self.assertIn(f"ROUND(I{row}-H{row},2)", ledger[f"J{row}"][1])
            self.assertEqual(ledger[f"K{row}"][0], "一致")
            source = re.match(r"^([^:]+\.txt):(\d+)", ledger[f"L{row}"][0])
            self.assertIsNotNone(source)
            line = self.logs[source[1]][int(source[2]) - 1]
            self.assertTrue(line.strip())
            # Every numeric reading must also occur on its cited observation line.
            numbers = re.findall(r"-?\$?\d+(?:\.\d+)?", line)
            self.assertIn(actual, [float(n.replace("$", "")) for n in numbers], (row, line))


if __name__ == "__main__":
    unittest.main()
