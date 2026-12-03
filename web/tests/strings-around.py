#!/usr/bin/env python3
"""Print the printable text around a byte pattern in a .u package.

Unreal packages keep their identifier table as plain NUL/length-terminated
strings, so dumping the neighbourhood of a known string is enough to see which
classes and assets sit next to it.

Usage:  python web/tests/strings-around.py <package> <pattern> [context]
"""

import re
import sys
from pathlib import Path

pkg = Path(sys.argv[1])
needle = sys.argv[2].encode("latin-1")
ctx = int(sys.argv[3]) if len(sys.argv) > 3 else 400

data = pkg.read_bytes()
printable = re.compile(rb"[\x20-\x7e]{4,}")

for m in re.finditer(re.escape(needle), data):
    start = max(0, m.start() - ctx)
    end = min(len(data), m.end() + ctx)
    words = [w.decode("latin-1") for w in printable.findall(data[start:end])]
    print(f"--- offset {m.start():#x} ---")
    print(" | ".join(words))
