"""Kerning by shape. Accented letters follow their base letter."""
import unicodedata

LEFT = {
    "A": "A", "T": "T", "V": "VW", "Y": "Y", "P": "P", "F": "F", "L": "L", "D": "DOQ", "R": "RK",
    "r": "r", "v": "vwy", "f": "f", "o": "obpeø", "k": "k", "stop": ".,…", "dash": "-–", "open": "“‘",
}
RIGHT = {
    "A": "A", "T": "T", "V": "VW", "Y": "Y", "O": "OCGQ", "o": "oceqdgœø", "a": "aæ", "u": "nmrupıijȷ", "s": "s",
    "v": "vwy", "stop": ".,…", "dash": "-–", "close": "”’",
}
PAIRS = {
    "A": {"T": -58, "V": -84, "Y": -78, "O": -26, "v": -40, "close": -84},
    "T": {"A": -72, "o": -76, "a": -72, "u": -44, "s": -66, "v": -44, "stop": -78, "dash": -64, "O": -16},
    "V": {"A": -84, "o": -52, "a": -56, "u": -30, "s": -46, "stop": -98, "dash": -44, "O": -24},
    "Y": {"A": -82, "o": -76, "a": -74, "u": -44, "s": -64, "stop": -96, "dash": -72, "O": -30, "v": -26},
    "P": {"A": -74, "o": -16, "a": -18, "stop": -108, "dash": -24},
    "F": {"A": -62, "o": -22, "a": -32, "stop": -92},
    "L": {"T": -58, "V": -66, "Y": -66, "O": -18, "v": -34, "close": -84},
    "D": {"A": -24, "V": -22, "Y": -30, "T": -14, "stop": -18},
    "R": {"T": -20, "V": -26, "Y": -26, "O": -14, "o": -12, "v": -14},
    "r": {"o": -10, "a": -10, "stop": -62, "dash": -22},
    "v": {"o": -12, "a": -10, "stop": -60},
    "f": {"o": -10, "stop": -30, "close": 40},
    "o": {"v": -10, "close": -20},
    "k": {"o": -16},
    "stop": {"close": -40, "T": -60, "V": -80, "Y": -80},
    "dash": {"T": -60, "V": -40, "Y": -70},
    "open": {"A": -80, "o": -20},
}


def features(names):
    def group(letters):
        return " ".join(n for c, n in names.items() if unicodedata.normalize("NFD", c)[0] in letters)

    lines = ["languagesystem DFLT dflt;", "languagesystem latn dflt;"]
    lines += [f"@L_{k} = [{group(v)}];" for k, v in LEFT.items()]
    lines += [f"@R_{k} = [{group(v)}];" for k, v in RIGHT.items()]
    lines.append("feature kern {")
    lines += [f"  pos @L_{a} @R_{b} {k};" for a, row in PAIRS.items() for b, k in row.items()]
    lines.append("} kern;")
    return "\n".join(lines)
