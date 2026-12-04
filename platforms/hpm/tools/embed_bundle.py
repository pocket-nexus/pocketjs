#!/usr/bin/env python3
"""Emit a 64-byte aligned C source file embedding a binary .pkb bundle."""
import sys
from pathlib import Path


def emit(symbol: str, src: Path, dst: Path) -> None:
    data = src.read_bytes()
    lines = [
        "#include <stddef.h>",
        "#include <stdint.h>",
        "",
        f"__attribute__((aligned(64))) const uint8_t {symbol}_data[{max(len(data), 1)}] = {{",
    ]
    if data:
        for i in range(0, len(data), 16):
            chunk = ", ".join(f"0x{b:02x}" for b in data[i : i + 16])
            lines.append(f"    {chunk},")
    else:
        lines.append("    0x00,")
    lines.append("};")
    lines.append(f"const size_t {symbol}_size = {len(data)}u;")
    lines.append("")
    content = "\n".join(lines)
    dst.parent.mkdir(parents=True, exist_ok=True)
    if not dst.exists() or dst.read_text() != content:
        dst.write_text(content)


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit("usage: embed_bundle.py <symbol> <input.pkb> <output.c>")
    emit(sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3]))
