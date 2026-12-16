"""Measure the Ocean Atlas page over the StopWatch USB Serial/JTAG console."""
import argparse
from datetime import datetime
import os
from pathlib import Path
import re
from statistics import median
import sys
import time

import serial
from serial.tools.list_ports import comports

root = Path(__file__).resolve().parents[3]
mote = Path(os.environ.get("POCKET_MOTE_ROOT", root.parent / "pocket-mote"))
sys.path.insert(0, str(mote / "tools"))
from probe import decode, png


def resolve_port(mac):
    devices = [
        p.device for p in comports()
        if (p.vid, p.pid) == (0x303A, 0x1001)
        and (p.serial_number or "").lower() == mac.lower()
    ]
    if len(devices) != 1:
        raise RuntimeError(f"Expected one ESP USB Serial/JTAG device for {mac}, found {devices}")
    return devices[0]


def request(usb, command, terminator, output, timeout=45):
    usb.write(f"mote {command}\r".encode())
    data = bytearray()
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        data.extend(usb.read(4096))
        if re.search(terminator, data[-4300:]):
            output.write_bytes(data)
            return data.decode("ascii", errors="replace")
    output.write_bytes(data)
    raise TimeoutError(f"{command} failed, see {output}")


def measure(usb, path):
    log = request(usb, "bench", rb"worst=\d+\r?\n", path)
    print(log.strip(), flush=True)
    return {k: int(v) for k, v in re.findall(r"(\w+)=(\d+)", log)}


def capture(usb, path):
    log = request(usb, "snap", rb"END [0-9a-f]{8}", path.with_suffix(".log"))
    width, pixels = decode(log)
    if width != 466 or len(pixels) != width * width:
        raise ValueError("Unexpected frame size")
    path.write_bytes(png(width, pixels))
    return pixels


def gestures(usb, out):
    def send(name):
        usb.write(f"mote {name}\r".encode())
        time.sleep(0.8)  # allow the four-sample drag and release to finish

    send("tap")
    try:
        idle = measure(usb, out / "paused.log")
        if idle["draws"] or idle["lcd"]:
            raise RuntimeError("Page redrew while paused")
        send("reset")
        before = capture(usb, out / "reset.png")
        send("drag")
        dragged = capture(usb, out / "drag.png")
        send("reset")
        after = capture(usb, out / "restored.png")
        if before == dragged or before != after:
            raise RuntimeError("Drag or camera reset failed")
    finally:
        send("tap")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mac", help="USB serial number, e.g. aa:bb:cc:dd:ee:ff")
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--gestures", action="store_true", help="inject pause, drag, reset and resume")
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("--runs must be positive")
    port = resolve_port(args.mac)
    out = root / ".pocket-build/validation/mote-stopwatch" / datetime.now().strftime("%Y%m%d-%H%M%S")
    out.mkdir(parents=True)
    print(port, out, flush=True)
    rates = []
    # One connection for the entire run. Some hosts reset the S3 on open.
    with serial.Serial(port, 115200, timeout=0.15) as usb:
        time.sleep(3.5)
        usb.reset_input_buffer()
        for i in range(args.runs):
            fields = measure(usb, out / f"bench-{i + 1}.log")
            if not fields["lcd"] == fields["draws"] == fields["frames"] == 90:
                raise RuntimeError("Incomplete run. Keep playback active for the full sample.")
            rates.append(1_000_000 * fields["lcd"] / fields["elapsed_us"])
        print(f"Median {median(rates):.2f} FPS", flush=True)
        capture(usb, out / "page.png")
        if args.gestures:
            gestures(usb, out)
        print(request(usb, "status", rb"touch=-?\d+\r?\n", out / "status.log").strip())


if __name__ == "__main__":
    main()
