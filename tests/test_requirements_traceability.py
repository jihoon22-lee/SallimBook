"""Check the published v2 evidence against the original requirement identifiers."""

import re
import unittest
from pathlib import Path

DOCS = Path(__file__).resolve().parents[1] / "docs"


def rows(filename):
    return [
        tuple(cell.strip() for cell in line.split("|")[1:-1])
        for line in (DOCS / filename).read_text(encoding="utf-8").splitlines()
        if re.match(r"^\|\s*R-\d+\s*\|", line)
    ]


class RequirementsTraceabilityTests(unittest.TestCase):
    def test_requirement_names_and_numbers_match_the_product_document(self):
        product = [row[:2] for row in rows("product-requirements.md")]
        self.assertTrue(product)
        self.assertEqual(len({identifier for identifier, _ in product}), len(product))
        self.assertCountEqual([row[:2] for row in rows("requirements-traceability.md")], product)

    def test_each_requirement_links_implementation_and_test_evidence(self):
        # validate_docs.py also verifies every local link resolves inside the repository.
        for row in rows("requirements-traceability.md"):
            with self.subTest(requirement=row[0]):
                self.assertEqual(len(row), 5)
                self.assertTrue(row[2])
                self.assertRegex(row[3], r"\]\(\.\./(?:apps|ops|services|scripts)/")
                self.assertRegex(row[4], r"\]\(\.\./(?:.*/)?tests?/|\]\(\.\./ops/test_")
