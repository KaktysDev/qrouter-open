import unittest

from source_guard import SourceLimitError, check_source

HEADER = 'OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[2];\ncreg c[2];\n'


def chain(levels):
    source = "gate g0 a { x a; x a; }\n"
    for level in range(1, levels):
        source += f"gate g{level} a {{ g{level - 1} a; g{level - 1} a; }}\n"
    return f"{source}g{levels - 1} q[0];"


class SourceGuardTest(unittest.TestCase):
    def test_accepts_ordinary_programs_and_counts_expansion(self):
        source, operations = check_source(HEADER + "gate bell a,b { h a; cx a,b; }\nbell q[0],q[1];\nmeasure q -> c;")
        self.assertIn('include "qelib1.inc";', source)
        self.assertEqual(operations, 4)

    def test_rewrites_standard_includes_and_drops_comments(self):
        source, _ = check_source("OPENQASM 2.0; include'qelib1.inc' ; // note\n/* more */ qreg q[1];")
        self.assertEqual(source, 'OPENQASM 2.0; include "qelib1.inc";\nqreg q[1];')

    def test_rejects_other_include_spellings(self):
        for statement in (
            'include"/etc/hostname";',
            "include '/etc/hostname';",
            'include /* note */ "/etc/hostname";',
            'include // note\n "/etc/hostname";',
            'include "lib/qelib1.inc";',
            'x q[0]include "other.inc";',
        ):
            with self.subTest(statement=statement):
                with self.assertRaises(SourceLimitError):
                    check_source(HEADER + statement)

    def test_rejects_programs_past_the_limits(self):
        cases = {
            "repeated definitions": HEADER + chain(40),
            "a wide register": HEADER + "qreg r[100000000];",
            "a wide broadcast": HEADER + "qreg r[1000];\n" + "x r;\n" * 300,
            "deep parentheses": HEADER + f"rz({'(' * 200}1{')' * 200}) q[0];",
            "a hidden definition": HEADER + "x q[0] gate a x { h x; }",
            "an unterminated comment": HEADER + "/*",
        }
        for label, source in cases.items():
            with self.subTest(label):
                with self.assertRaises(SourceLimitError):
                    check_source(source)


if __name__ == "__main__":
    unittest.main()
