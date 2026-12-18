"""OpenOCD operations for one HPM6800EVK on a specified USB port."""

import argparse
import hashlib
import os
from pathlib import Path
import re
import secrets
import struct
import subprocess
import tempfile

FLASH, RAM = 0x80000000, 0x48000000
CAPACITY = 16 << 20
REPORT = 0x4C000000
MAGIC = 0x535A4556
FRAME_BYTES = 1024 * 600 * 2
FIELDS = (
    "magic stage error frames flips time_ms fps100 draw_us max_us gpu_id cpu_hz gpu_hz "
    "lcd_hz front capture request captured paths vertices blits copies tiles distance_m "
    "kmh leg lap rate night light underflows missed keys heap_free stack_words trap_pc"
).split()


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def quoted(file):
    name = str(file.absolute())
    require(not re.search(r"[{}\n\r\\]", name), "Unsupported path character")
    return "{" + name + "}"


def check_image(data, base):
    # The raw SDK image begins at the configuration block, 1 KiB into NOR.
    require(0x2C00 < len(data) <= CAPACITY - 0x400, "Unexpected image size")
    require(struct.unpack_from("<4I", data) == (0xFCF90001, 7, 0, 0), "Wrong XPI configuration")
    h = struct.unpack_from("<12I", data, 0xC00)
    require(
        h[0] == 0x9010BF and h[4] == 0x2000 and h[5] > 0 and h[5] + 0x2C00 == len(data),
        "Invalid HPM boot header",
    )
    require(h[8] == h[10] == base + 0x3000, "Wrong image load or entry address")


def checked_backup(path):
    stock = path.read_bytes()
    expected = Path(str(path) + ".sha256").read_text().split()[0]
    require(len(stock) == CAPACITY and sha(stock) == expected, "Invalid board backup or checksum")
    return stock


def read_firmware(path, base):
    data = path.read_bytes()
    check_image(data, base)
    digest = Path(str(path) + ".sha256")
    if digest.exists():
        require(digest.read_text().split()[:1] == [sha(data)], "Firmware checksum mismatch")
    return data


def payload(stock, firmware, sector_size):
    check_image(firmware, FLASH)
    require(len(stock) == CAPACITY and sector_size in (4096, 65536), "Unexpected flash geometry")
    end = 0x400 + len(firmware)
    rounded = ((end + sector_size - 1) // sector_size) * sector_size
    return stock[:0x400] + firmware + stock[end:rounded]


def measurements(output):
    words = []
    for line in output.splitlines():
        if line.startswith(f"0x{REPORT + 4 * len(words):08x}:"):
            words.extend(int(x, 16) for x in line.split()[1:])
            if len(words) == len(FIELDS):
                r = dict(zip(FIELDS, words))
                require(r["magic"] == MAGIC and r["gpu_id"] == 0x555, "Cruise is not running")
                require(
                    r["stage"] == 6 and not r["error"],
                    f"Stage {r['stage']}, error 0x{r['error']:x}",
                )
                yield r
                words = []
    require(not words, "Incomplete report")


def report(output, count=1):
    rows = list(measurements(output))
    require(len(rows) == count, f"Expected {count} measurements, got {len(rows)}")
    r = rows[-1]
    print(
        f"{r['frames']} frames, {r['fps100'] / 100:.2f} fps, {r['draw_us']} us, "
        f"lap {r['lap']}, leg {r['leg'] + 1}, {r['distance_m']} m, {r['kmh']} km/h, "
        f"rate {r['rate']}x, underflows {r['underflows']}, missed {r['missed']}"
    )
    if count > 1:
        # The scanout and frame counters are independent. Compute displayed
        # FPS from actual LCDC shadow loads, using the device clock.
        first = rows[0]
        elapsed = (r["time_ms"] - first["time_ms"]) & 0xFFFFFFFF
        flips = (r["flips"] - first["flips"]) & 0xFFFFFFFF
        require(elapsed and flips, "Display is not advancing")
        require(
            all(
                x["frames"] != y["frames"] and x["flips"] != y["flips"]
                for x, y in zip(rows, rows[1:])
            ),
            "Display has stalled",
        )
        print(
            f"GC{r['gpu_id']:x} at {r['gpu_hz'] / 1e6:g} MHz, "
            f"LCD at {r['lcd_hz'] / 1e6:g} MHz, "
            f"{flips} flips in {elapsed / 1000:.3f} s ({flips * 1000 / elapsed:.3f} fps), "
            f"legs sampled {len(set(x['leg'] for x in rows))}, "
            f"laps {first['lap']} to {r['lap']}, "
            f"{max(x['paths'] for x in rows)} paths, "
            f"{max(x['blits'] for x in rows)} blits, "
            f"{max(x['copies'] for x in rows)} PDMA copies (sampled peaks)"
        )
        require(not r["underflows"] and not r["missed"], "Scanout error")
    return r


class Device:
    def __init__(self, opts):
        require(re.fullmatch(r"\d+-\d+(\.\d+)*", opts.usb), "Use a USB port path, e.g. 3-6.4")
        self.command = [opts.openocd]
        if opts.scripts:
            self.command += ["-s", str(opts.scripts)]
        self.command += [
            "-c",
            "tcl port disabled; telnet port disabled; gdb port disabled",
            "-c",
            f"adapter usb location {opts.usb}",
            "-f",
            "board/hpmicro/hpm6800evk.cfg",
            "-c",
            "adapter speed 10000",
            "-c",
            "init",
            "-c",
            "riscv set_mem_access sysbus",
            "-c",
            "if {[lindex [read_memory 0xf3050100 32 1] 0] != 0x10204141} "
            '{error "Unexpected HPM part"}',
        ]

    def run(self, *steps):
        args = self.command.copy()
        for step in steps + ("shutdown",):
            args.extend(["-c", step])
        result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        if result.returncode or "Error:" in result.stdout:
            raise RuntimeError(result.stdout[-2600:])
        return result.stdout

    def status(self, seconds=0):
        require(seconds >= 0, "Duration must be non-negative")
        command = f"mdw 0x{REPORT:x} {len(FIELDS)}"
        if not seconds:
            return report(self.run(command))
        # Jim Tcl drops each loop body's result unless it is printed.
        repeat = f"for {{set i 0}} {{$i < {seconds}}} {{incr i}} {{sleep 1000; echo [{command}]}}"
        return report(self.run(command, repeat), seconds + 1)

    def snapshot(self, path):
        r = self.status()
        ptr = r["capture"]
        require(REPORT < ptr <= REPORT + (32 << 20) - FRAME_BYTES, "Invalid capture area")
        token = secrets.randbelow(0x7FFFFFFD) + 1
        if token == r["captured"]:
            token += 1
        with tempfile.TemporaryDirectory() as temp:
            raw = Path(temp) / "frame.bin"
            self.run(
                'if {[lindex [read_memory 0x4c000000 32 1] 0] != 0x535a4556} {error "Not running"}',
                f"mww 0x4c00003c {token}",
                "sleep 350",
                f"if {{[lindex [read_memory 0x4c000040 32 1] 0] != {token}}} "
                '{error "Snapshot timeout"}',
                f"dump_image {quoted(raw)} 0x{ptr:x} {FRAME_BYTES}",
            )
            subprocess.run(
                [
                    "ffmpeg",
                    "-loglevel",
                    "error",
                    "-n",
                    "-f",
                    "rawvideo",
                    "-pixel_format",
                    "rgb565le",
                    "-video_size",
                    "1024x600",
                    "-i",
                    str(raw),
                    "-frames:v",
                    "1",
                    "-update",
                    "1",
                    str(path),
                ],
                check=True,
            )

    def backup(self, path):
        digest = Path(str(path) + ".sha256")
        require(not path.exists() and not digest.exists(), "Backup already exists")
        with tempfile.TemporaryDirectory() as temp:
            a, b = Path(temp) / "a.bin", Path(temp) / "b.bin"
            self.run(
                f"dump_image {quoted(a)} 0x80000000 {CAPACITY}",
                f"dump_image {quoted(b)} 0x80000000 {CAPACITY}",
            )
            data = a.read_bytes()
            require(len(data) == CAPACITY and data == b.read_bytes(), "Mismatched flash reads")
            with path.open("xb") as f:
                f.write(data)
            with digest.open("x") as f:
                f.write(sha(data) + "  " + path.name + "\n")
        print(f"{path}  {sha(data)}")

    def try_ram(self, path):
        read_firmware(path, RAM)
        image = f"{quoted(path)} 0x48000400 bin"
        output = self.run(
            "reset init",
            f"load_image {image}",
            f"verify_image {image}",
            "mww 0x4c000000 0",
            "resume 0x48003000",
            "sleep 3300",
            f"mdw 0x{REPORT:x} {len(FIELDS)}",
        )
        require(report(output)["frames"] > 0, "No rendered frames")

    def probe(self):
        # Probe uses the target's instruction RAM for the flash driver.
        # Reset back to the installed firmware after inspection.
        # Some OpenOCD builds return TCL_ERROR *after* producing a complete
        # sector listing because hpm_xpi has no driver-specific info hook.
        # Require a successful probe and validate the entire table below.
        text = self.run(
            "reset init",
            "flash probe 0",
            "catch {flash info 0 sectors} listing; echo $listing",
            "reset run",
        )
        bank = re.search(r"hpm_xpi\s+at 0x0*80000000, size 0x([a-fA-F0-9]+)", text)
        require(bank and int(bank[1], 16) == CAPACITY, "Expected a 16 MiB XPI bank")
        blocks = re.findall(
            r"#\s*(\d+): 0x([\da-fA-F]+)\s+\(0x([\da-fA-F]+)[^)]*\) "
            r"(?:not protected|protection state unknown)",
            text,
        )
        require(blocks, "Missing NOR sectors")
        sector = int(blocks[0][2], 16)
        require(len(blocks) * sector == CAPACITY, "Sector count does not match the bank")
        for i, (number, offset, size) in enumerate(blocks):
            require(
                int(number) == i and int(offset, 16) == i * sector and int(size, 16) == sector,
                f"Invalid NOR sector {i}",
            )
        print(f"XPI0 at 0x80000000, {len(blocks)} sectors of {sector} bytes")
        return sector

    def program(self, image, backup, restore):
        stock = checked_backup(backup)
        firmware = read_firmware(image, FLASH)
        area = payload(stock, firmware, self.probe())
        installed = area + stock[len(area) :]
        before, after = (installed, stock) if restore else (stock, installed)
        with tempfile.TemporaryDirectory() as tmp:
            expected = Path(tmp) / "before.bin"
            change = Path(tmp) / "sectors.bin"
            readback = Path(tmp) / "readback.bin"
            expected.write_bytes(before)
            change.write_bytes(after[: len(area)])
            print(f"Checking current NOR before programming {len(area)} bytes", flush=True)
            # A failed preflight stops OpenOCD before erase. Check the whole
            # bank, including preserved sectors, before allowing a ROM boot.
            preflight = self.run(
                "reset init",
                f"verify_image {quoted(expected)} 0x80000000 bin",
            )
            require(f"verified {CAPACITY} bytes" in preflight, "Full bank preflight failed")
            print("Verified current bank, programming image sectors", flush=True)
            output = self.run(
                "reset init",
                "flash probe 0",
                f"flash write_image erase {quoted(change)} 0x80000000 bin",
                f"verify_image {quoted(change)} 0x80000000 bin",
                f"dump_image {quoted(readback)} 0x80000000 {CAPACITY}",
            )
            require(readback.read_bytes() == after, "NOR readback mismatch")
            print(output[-500:])
            print("Verified bank SHA-256", sha(after))
        self.run("reset run", "sleep 4200")
        if not restore:
            r = self.status()
            require(0 < r["frames"] and r["time_ms"] < 15000, "Automatic start not confirmed")


if __name__ == "__main__":
    os.umask(0o077)
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--openocd", default="openocd")
    cli.add_argument("--scripts", type=Path)
    cli.add_argument("--usb", required=True, help="Physical USB port, e.g. 3-6.4")
    actions = cli.add_subparsers(dest="action", required=True)
    actions.add_parser("status").add_argument(
        "--seconds", type=int, default=0, help="Measure displayed frame rate over this interval"
    )
    actions.add_parser("probe", help="Reset the board and probe XPI0, then boot from NOR")
    for name in ("backup", "capture", "ram"):
        actions.add_parser(name).add_argument("file", type=Path)
    for name in ("install", "restore"):
        action = actions.add_parser(name)
        action.add_argument("image", type=Path, help="Flash build of the demo")
        action.add_argument("backup", type=Path, help="Original bank with adjacent .sha256 file")
    args = cli.parse_args()
    device = Device(args)
    if args.action == "status":
        device.status(args.seconds)
    elif args.action == "probe":
        device.probe()
    elif args.action == "backup":
        device.backup(args.file)
    elif args.action == "capture":
        device.snapshot(args.file)
    elif args.action == "ram":
        device.try_ram(args.file)
    else:
        device.program(args.image, args.backup, args.action == "restore")
