# Use the same OSM extract, routing graph and Blender car renders as the EVK.
ROOT := $(abspath ../..)
HPM := ../hpm/shenzhen
OUT ?= $(ROOT)/.pocket-build/hpm6880-cruise
SOURCE := $(OUT)/generated
GEN := target/generated
PYTHON ?= python3
CJK ?= /usr/share/fonts/noto-cjk/NotoSansCJK-Medium.ttc
LATIN ?= /usr/share/fonts/Adwaita/AdwaitaSans-Regular.ttf
export PYTHONDONTWRITEBYTECODE := 1

.PHONY: all assets fonts city verify check
all: assets
	bun build.ts

verify: assets
	bun build.ts --verify

city:
	$(MAKE) -C $(HPM) assets OUT="$(OUT)" PYTHON="$(PYTHON)"

$(GEN):
	mkdir -p "$@"

$(SOURCE)/city.bin $(SOURCE)/art_ids.h &: | city
	test -s "$@"

$(GEN)/city.bin $(GEN)/palettes.bin &: tools/tiles.py tools/layout.py $(SOURCE)/city.bin | $(GEN)
	$(PYTHON) tools/tiles.py "$(SOURCE)" "$(GEN)"

$(GEN)/hud.otf $(GEN)/street-names.txt $(GEN)/glyphs.bin $(GEN)/glyphs.h &: tools/fonts.py tools/layout.py $(SOURCE)/city.bin $(wildcard app/*.ts*) $(CJK) $(LATIN) | $(GEN)
	$(PYTHON) tools/fonts.py "$(SOURCE)" "$(GEN)" "$(CJK)" "$(LATIN)"

fonts: $(GEN)/hud.otf $(GEN)/street-names.txt $(GEN)/glyphs.bin $(GEN)/glyphs.h
assets: fonts $(GEN)/city.bin $(GEN)/palettes.bin

ART := $(addprefix $(GEN)/,art_ids.h sprites.h art.bin overview.h pic1.png icon0.png digits-day.png digits-night.png Psp.toml)
$(ART) &: tools/artwork.py tools/layout.py $(HPM)/tools/art.py $(HPM)/tools/overview.py $(SOURCE)/art_ids.h $(SOURCE)/city.bin $(CJK) $(LATIN) | $(GEN)
	$(PYTHON) tools/artwork.py "$(SOURCE)" "$(GEN)" "$(CJK)" "$(LATIN)"

assets: $(ART)

SHARED := $(addprefix $(HPM)/src/,drive.c paint.c road.c)
NATIVE := src/map.c src/scene.c src/trip.c
$(GEN)/test: $(NATIVE) src/scene.h $(SHARED) src/data.S tests/geometry.c $(wildcard $(HPM)/src/*.h) $(ART) $(GEN)/city.bin $(GEN)/palettes.bin $(GEN)/glyphs.bin $(GEN)/glyphs.h
	$(CC) -std=gnu11 -O2 -Wall -Wextra -Werror -DCRUISE_CITY_IN_RAM -Isrc -I$(HPM)/src -I$(GEN) -Wa,-I$(GEN) $(NATIVE) $(SHARED) src/data.S tests/geometry.c -lm -lz -o "$@"

check: $(GEN)/test
	$(GEN)/test --sweep
