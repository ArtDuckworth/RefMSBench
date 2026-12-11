"""Check synthetic names against Cabinet Resolution No. 55, not another alphabet."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]


def ukrainian_transliteration(word):
    basic = dict(zip("абвгґдежзиіклмнопрстуфхцчшщь", [
        "a", "b", "v", "h", "g", "d", "e", "zh", "z", "y", "i", "k", "l", "m", "n",
        "o", "p", "r", "s", "t", "u", "f", "kh", "ts", "ch", "sh", "shch", ""]))
    positional = {"є": ("ye", "ie"), "ї": ("yi", "i"), "й": ("y", "i"), "ю": ("yu", "iu"), "я": ("ya", "ia")}
    value, index, result = word.lower(), 0, []
    while index < len(value):
        if value[index:index + 2] == "зг":
            result.append("zgh")
            index += 2
            continue
        letter = value[index]
        if letter in positional:
            result.append(positional[letter][0 if index == 0 else 1])
        elif letter not in "'’ʼ":
            result.append(basic[letter])  # Reject non-Ukrainian letters.
        index += 1
    return "".join(result).capitalize()


class LiveNameTests(unittest.TestCase):
    def test_equal_expanded_unique_lists_follow_the_ukrainian_table(self):
        source = (ROOT / "src/workloads/k6/live-model.js").read_text()
        for name in ("FIRST", "LAST"):
            body = re.search(r"export const " + name + r" = \[(.*?)\];", source, re.S).group(1)
            pairs = re.findall(r'"([A-Za-z]+)",\s*// ([^\n]+)', body)
            self.assertEqual(len(pairs), 40, name)
            self.assertEqual(len({latin for latin, _ in pairs}), 40, name)
            for latin, ukrainian in pairs:
                with self.subTest(name=ukrainian):
                    self.assertEqual(latin, ukrainian_transliteration(ukrainian))

    def test_official_positional_and_distinct_letter_examples(self):
        examples = {"Андрій": "Andrii", "Галина": "Halyna", "Гліб": "Hlib", "Ґалаґан": "Galagan",
                    "Євген": "Yevhen", "Їжакевич": "Yizhakevych", "Йосип": "Yosyp", "Юлія": "Yuliia",
                    "Уляна": "Uliana", "Олійник": "Oliinyk", "Згурський": "Zghurskyi", "Мар'яна": "Mariana"}
        for ukrainian, latin in examples.items():
            self.assertEqual(ukrainian_transliteration(ukrainian), latin)
        for word in ("Еленаы", "Алёна", "Эмиль", "Объект"):
            with self.assertRaises(KeyError):
                ukrainian_transliteration(word)
