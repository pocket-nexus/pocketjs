ROOT := $(abspath ../..)
PROFILES ?= $(ROOT)/programs/cruise/cities
DATA ?= $(ROOT)/.pocket-build/cruise/data
PACKS ?= $(ROOT)/.pocket-build/cruise
CITIES ?= shenzhen kyoto
PYTHON ?= python3
CJK ?= /usr/share/fonts/noto-cjk/NotoSansCJK-Medium.ttc
LATIN ?= /usr/share/fonts/Adwaita/AdwaitaSans-Regular.ttf
export PYTHONDONTWRITEBYTECODE := 1

.PHONY: all assets verify check
all: assets
	bun build.ts

verify: assets
	bun build.ts --verify

assets:
	$(PYTHON) tools/pack.py --profiles "$(PROFILES)" --data "$(DATA)" --packs "$(PACKS)" --cjk "$(CJK)" --latin "$(LATIN)" $(CITIES)

check: assets
	bun test ../cruise/tests/ui.test.ts
	cargo test --locked -p pocket-cruise
	cargo run --release --locked -p pocketjs-shenzhen -- --sweep
