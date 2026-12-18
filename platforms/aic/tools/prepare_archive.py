#!/usr/bin/env python3
"""Prepare a riscv32imafc Rust staticlib for linking with Xuantie RISC-V GCC.

1. Strips soft-float compiler-rt C objects bundled inside the staticlib
   (identified by the shared hash prefix of int_util.o / popcountsi2.o), since
   ArtInChip firmware links with ilp32f and supplies those symbols from libgcc.
2. Removes .riscv.attributes sections emitted by modern LLVM (e.g. zmmul/zaamo/
   zalrsc/zca/zcf decomposed names) so older binutils (such as Xuantie V2.6.1 /
   binutils 2.35) links cleanly while preserving ELF e_flags (RVC + single-float).
"""
import os
import re
import subprocess
import sys


def prepare(archive: str, archiver: str, objcopy: str = "") -> int:
    listing = subprocess.check_output([archiver, "t", archive], text=True)
    members = [line.strip() for line in listing.splitlines() if line.strip()]
    unresolved = [m for m in members if re.match(r"^/[0-9]+$", m)]
    if unresolved:
        raise RuntimeError(
            f"{archiver} does not resolve GNU archive long names; pass GNU ar or llvm-ar"
        )
    prefix = ""
    for member in members:
        match = re.match(r"^([0-9a-f]+)-(int_util|popcountsi2)\.o$", member)
        if match:
            prefix = match.group(1)
            break
    removed = 0
    if prefix:
        to_remove = [m for m in members if re.match(rf"^{prefix}-[A-Za-z0-9_]+\.o$", m)]
        if to_remove:
            subprocess.check_call([archiver, "d", archive, *to_remove])
            removed = len(to_remove)

    if objcopy and os.path.isfile(objcopy):
        subprocess.check_call([objcopy, "--remove-section=.riscv.attributes", archive])
    return removed


if __name__ == "__main__":
    if len(sys.argv) not in (3, 4):
        sys.stderr.write("usage: prepare_archive.py <archive.a> <ar> [objcopy]\n")
        sys.exit(2)
    objcopy_bin = sys.argv[3] if len(sys.argv) == 4 else ""
    count = prepare(sys.argv[1], sys.argv[2], objcopy_bin)
    print(f"PocketJS prepared {sys.argv[1]} (removed {count} soft-float compiler-rt objects)")
