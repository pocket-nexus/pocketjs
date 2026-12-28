"""Offline tests for the NOR transaction. Never opens a USB connection."""

from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
import re
import struct
import unittest
from unittest.mock import Mock

from device import (
    Device,
    CAPACITY,
    FIELDS,
    FLASH,
    MAGIC,
    RAM,
    REPORT,
    check_image,
    payload,
    report,
    sha,
)


def boot_image(base):
    image = bytearray(0x5A30)
    struct.pack_into("<4I", image, 0, 0xFCF90001, 7, 0, 0)
    struct.pack_into(
        "<12I",
        image,
        0xC00,
        0x9010BF,
        0,
        0,
        0,
        0x2000,
        len(image) - 0x2C00,
        0,
        0,
        base + 0x3000,
        0,
        base + 0x3000,
        0,
    )
    return bytes(image)


class TestDevice(unittest.TestCase):
    def test_scanout_measurement(self):
        def sample(clock, flips, **overrides):
            data = dict(
                magic=MAGIC,
                gpu_id=0x555,
                stage=6,
                frames=flips + 1,
                flips=flips,
                time_ms=clock,
                **overrides,
            )
            words = [f"{data.get(field, 0):08x}" for field in FIELDS]
            return "".join(
                f"0x{REPORT + i * 4:08x}: " + " ".join(words[i : i + 8]) + "\n"
                for i in range(0, len(words), 8)
            )

        initial = sample(0xFFFFFF00, 5)
        final = sample(744, 63)
        with redirect_stdout(StringIO()) as log:
            self.assertEqual(report(initial + final, 2)["flips"], 63)
            self.assertIn("58.000 fps", log.getvalue())
            for bad in ("", initial, sample(744, 63, underflows=1), sample(744, 63, error=1)):
                with self.assertRaises(RuntimeError):
                    report(initial + bad, 2)

    def test_type_and_range(self):
        check_image(boot_image(FLASH), FLASH)
        check_image(boot_image(RAM), RAM)
        for bad in (
            boot_image(RAM),
            boot_image(FLASH)[:-1],
            boot_image(FLASH) + b"!",
            bytes(0x5000),
        ):
            with self.assertRaises(RuntimeError):
                check_image(bad, FLASH)

    def test_geometry(self):
        dev = Mock()
        text = "#0 : hpm_xpi at 0x80000000, size 0x01000000, buswidth 0, chipwidth 0\n"
        text += "".join(
            f"\t#{i:3}: 0x{i * 4096:08x} (0x1000 4kB) protection state unknown\n"
            for i in range(4096)
        )
        dev.run.return_value = text
        with redirect_stdout(StringIO()):
            self.assertEqual(Device.probe(dev), 4096)
        for invalid in (
            text.replace("0x01000000", "0x02000000"),
            text.replace("0x00001000", "0x00002000"),
            text.replace("protection state unknown", "protected", 1),
            text[:-100],
        ):
            dev.run.return_value = invalid
            with self.assertRaises(RuntimeError):
                Device.probe(dev)

    def test_preserve_edges(self):
        stock = bytes(range(256)) * (CAPACITY // 256)
        app = boot_image(FLASH)
        for sector in (4096, 65536):
            data = payload(stock, app, sector)
            end = len(app) + 1024
            self.assertEqual(len(data) % sector, 0)
            self.assertEqual(data[:1024], stock[:1024])
            self.assertEqual(data[1024:end], app)
            self.assertEqual(data[end:], stock[end : len(data)])

    def test_round_trip_and_preflight(self):
        with TemporaryDirectory() as tmp, redirect_stdout(StringIO()):
            backup = Path(tmp) / "original.bin"
            image = Path(tmp) / "cruise.bin"
            stock = b"\xa5" * CAPACITY
            memory = bytearray(stock)
            backup.write_bytes(stock)
            image.write_bytes(boot_image(FLASH))
            (Path(tmp) / "original.bin.sha256").write_text(sha(stock))
            mock = Mock()
            mock.probe.return_value = 4096
            mock.status.return_value = {"frames": 30, "time_ms": 1000}
            count = 0

            def run(*commands):
                nonlocal count
                for cmd in commands:
                    hit = re.search(r"[{](.*)[}]", cmd)
                    if not hit:
                        continue
                    path = Path(hit[1])
                    if cmd.startswith("verify_image"):
                        if memory[: path.stat().st_size] != path.read_bytes():
                            raise RuntimeError("Unexpected target")
                    elif cmd.startswith("flash write_image"):
                        count += 1
                        memory[: path.stat().st_size] = path.read_bytes()
                    elif cmd.startswith("dump_image"):
                        path.write_bytes(memory)
                return f"verified {CAPACITY} bytes"

            mock.run.side_effect = run
            digest = Path(str(image) + ".sha256")
            digest.write_text(sha(boot_image(RAM)))
            with self.assertRaisesRegex(RuntimeError, "Firmware checksum mismatch"):
                Device.program(mock, image, backup, False)
            mock.probe.assert_not_called()
            digest.write_text(sha(image.read_bytes()) + "  cruise.bin\n")
            memory[0] = 0
            with self.assertRaises(RuntimeError):
                Device.program(mock, image, backup, False)
            self.assertEqual(count, 0)
            memory[0] = stock[0]
            Device.program(mock, image, backup, False)
            self.assertEqual(memory[1024 : 1024 + image.stat().st_size], image.read_bytes())
            Device.program(mock, image, backup, True)
            self.assertEqual(memory, stock)
            self.assertEqual(count, 2)


if __name__ == "__main__":
    unittest.main()
