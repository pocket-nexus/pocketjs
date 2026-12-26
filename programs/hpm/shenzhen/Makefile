# GNU Make 4.3+. All generated data lives outside the sources.
ROOT := $(abspath ../../..)
OUT ?= $(ROOT)/.pocket-build/hpm6880-cruise
DATA := $(OUT)/data
COMMON := $(ROOT)/programs/cruise
TOOLS := $(COMMON)/tools
CITY_CONFIG := $(TOOLS)/profile_city.py $(COMMON)/cities/shenzhen.json
export CRUISE_CITY_FILE := $(COMMON)/cities/shenzhen.json
GEN := $(OUT)/generated
PBF ?= $(DATA)/guangdong.osm.pbf
PYTHON ?= python3
BLENDER_PYTHON ?= $(OUT)/blender/bin/python
CJK ?= /usr/share/fonts/noto-cjk/NotoSansCJK-Medium.ttc
LATIN ?= /usr/share/fonts/Adwaita/AdwaitaSans-Regular.ttf
PROFILE ?= OFF
JOBS ?= 4
SCENE := $(wildcard src/*.c)
HEADERS := $(wildcard src/*.h)
HOST_FLAGS := -std=gnu11 -O2 -Wall -Wextra -Werror -Isrc -I$(GEN) -Wa,-I$(GEN)
HOST_SRC := $(SCENE) host/main.c host/data.S host/cairo.c
CITY := $(GEN)/city.bin $(GEN)/names.txt $(GEN)/route.geojson
OVERVIEW := $(GEN)/overview.h $(GEN)/overview.txt $(GEN)/overview-0.rgb565 $(GEN)/overview-1.rgb565
CARS := $(addprefix $(GEN)/car-,$(addsuffix .png,0 2 4 6 8 10 12 14)) \
        $(foreach car,crossover van,$(addprefix $(GEN)/$(car)-,$(addsuffix .png,0 7 14)))
ASSETS := $(GEN)/city.bin $(GEN)/art.bin $(GEN)/art_ids.h $(GEN)/overview.h
export PYTHONDONTWRITEBYTECODE := 1

.PHONY: check assets preview sweep ram flash
check: $(OUT)/test $(OUT)/preview
	$(OUT)/test
	$(PYTHON) tools/check.py $(GEN)
	$(PYTHON) tools/test_device.py

assets: $(ASSETS)
preview: $(OUT)/preview

sweep: $(OUT)/sweep
	ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 $(OUT)/sweep --sweep 1

$(DATA) $(GEN) $(OUT):
	mkdir -p "$@"

$(DATA)/city.jsonl.gz: $(PBF) $(TOOLS)/extract.py $(CITY_CONFIG) | $(DATA)
	$(PYTHON) $(TOOLS)/extract.py "$<" "$@"

$(DATA)/details.jsonl.gz: $(PBF) $(TOOLS)/details.py $(TOOLS)/extract.py $(CITY_CONFIG) | $(DATA)
	$(PYTHON) $(TOOLS)/details.py "$<" "$@"

$(CITY) &: $(DATA)/city.jsonl.gz $(DATA)/details.jsonl.gz $(TOOLS)/city.py $(TOOLS)/route.py $(TOOLS)/overview.py $(CITY_CONFIG) | $(GEN)
	$(PYTHON) $(TOOLS)/city.py "$(DATA)/city.jsonl.gz" "$(DATA)/details.jsonl.gz" "$(GEN)"

$(OVERVIEW) &: $(DATA)/city.jsonl.gz $(TOOLS)/overview.py $(TOOLS)/route.py $(CITY_CONFIG) | $(GEN)
	$(PYTHON) $(TOOLS)/overview.py "$<" "$(GEN)"

$(CARS) &: tools/car.py | $(GEN)
	XDG_CONFIG_HOME="$(OUT)/bconfig" "$(BLENDER_PYTHON)" tools/car.py "$(GEN)" --samples 32

$(GEN)/art.bin $(GEN)/art_ids.h &: tools/art.py $(TOOLS)/cruise_icons.py $(GEN)/names.txt $(OVERVIEW) $(CARS) $(CJK) $(LATIN)
	$(PYTHON) tools/art.py "$(GEN)" --cjk "$(CJK)" --latin "$(LATIN)"

$(OUT)/test: host/test.c host/data.S src/drive.c $(HEADERS) $(GEN)/city.bin | $(OUT)
	$(CC) $(HOST_FLAGS) -DROUTE_ONLY host/test.c host/data.S src/drive.c -lm -o "$@"

$(OUT)/preview: $(HOST_SRC) $(HEADERS) $(ASSETS) | $(OUT)
	$(CC) $(HOST_FLAGS) $(HOST_SRC) $$(pkg-config --libs --cflags cairo) -lm -o "$@"

$(OUT)/sweep: $(HOST_SRC) $(HEADERS) $(ASSETS) | $(OUT)
	$(CC) $(HOST_FLAGS) -g -fsanitize=address,undefined -fno-omit-frame-pointer \
		$(HOST_SRC) $$(pkg-config --libs --cflags cairo) -lm -o "$@"

# Both targets build binaries. Only the explicit tools/device.py commands
# access USB, so a rebuild cannot interrupt an installed demo.
ram flash: $(ASSETS)
	cmake -S . -B "$(OUT)/$@" -GNinja -DCMAKE_BUILD_TYPE=Release \
		-DCRUISE_RAM=$(if $(filter ram,$@),ON,OFF) -DCRUISE_PROFILE=$(PROFILE) -DDATA_DIR="$(GEN)"
	cmake --build "$(OUT)/$@" -j$(JOBS)
