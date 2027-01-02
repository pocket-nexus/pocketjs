# The Nintendo DSi program: the PocketJS runtime on the ARM9 (libnds), composed
# through the QuickJS facade, with the application bundle in the ROM's slot.
#
# `make` builds the generic ROM. Its bundle slot is empty, and
# `bun tools/pocket.ts pack --target dsi` writes an application's bundle into it
# (tools/repack/dsi.ts), so one ROM serves every application. Inputs come from the
# build (tools/build/programs/dsi.ts), or from these defaults for a manual build:
#
#   POCKETJS_ROOT          the repository root (default: this directory's ../..)
#   POCKETJS_RUNTIME_LIB   libpocket_native_program.a for armv5te-none-eabi
#   POCKETJS_QUICKJS_DIR   QuickJS sources (quickjs.h) and libquickjs.a for the ARM9
#   POCKETJS_PROFILE_DIR   the exported pocket_profile.h
#   POCKETJS_BUILD_DIR     object directory (default: build/)
#   POCKETJS_OUT_DSI       the ROM (default: $(POCKETJS_BUILD_DIR)/nintendo-dsi.nds)
#   APP_NATIVE, APP_GEN    optional: an application's native C and the
#                          bindings_gen.c that scripts/gen-bindings.ts writes. A ROM
#                          built with them is specific to that application.
#   OPT, ARCH_MODE         the optimization level and instruction set (see README)
#   PROFILE=1              timing on the bottom screen (nintendo-dsi-profile.nds)

DEVKITPRO ?= /opt/devkitpro
DEVKITARM ?= $(DEVKITPRO)/devkitARM
CALICO := $(DEVKITPRO)/calico
PREFIX := $(DEVKITARM)/bin/arm-none-eabi-
CC := $(PREFIX)gcc

POCKETJS_ROOT ?= $(CURDIR)/../..
PLATFORM := $(POCKETJS_ROOT)/platforms/dsi
QUICKJS_FACADE := $(POCKETJS_ROOT)/programs/native/quickjs
GUEST := $(POCKETJS_ROOT)/engine/guest-quickjs
CONTRACTS := $(POCKETJS_ROOT)/contracts/generated
NATIVE_PROGRAM_INCLUDE := $(POCKETJS_ROOT)/programs/native/runtime/include
POCKETJS_RUNTIME_LIB ?= $(POCKETJS_ROOT)/.pocket-build/dsi/rust-o3/armv5te-none-eabi/release/libpocket_native_program.a
POCKETJS_QUICKJS_DIR ?= $(POCKETJS_ROOT)/.pocket-build/dsi/qjs-arm-o2
POCKETJS_PROFILE_DIR ?= $(POCKETJS_ROOT)/.pocket-build/dsi/profile
POCKETJS_BUILD_DIR ?= $(CURDIR)/build
POCKETJS_TARGET ?= nintendo-dsi
POCKETJS_HOST_ABI ?= 12
PROFILE ?=
TARGET := nintendo-dsi$(if $(PROFILE),-profile)
BUILD := $(POCKETJS_BUILD_DIR)
POCKETJS_OUT_DSI ?= $(BUILD)/$(TARGET).nds
ELF := $(BUILD)/$(TARGET).elf

# The speed build: the host and QuickJS in ARM mode at -O3 and -O2. Thumb and -Os
# trade speed for size; the ROM fits either way.
OPT ?= -O3
ARCH_MODE ?= -marm
ARCH := -march=armv5te -mtune=arm946e-s $(ARCH_MODE)

CFLAGS := -g $(OPT) -std=gnu11 -Wall -Wextra -ffunction-sections -fdata-sections $(ARCH) \
  $(if $(PROFILE),-DPOCKET_PROFILE) -D__NDS__ -DARM9 -DJS_NO_NAN_BOXING -DPOCKET_QJS_BELLARD -D_GNU_SOURCE \
  -DCONFIG_VERSION='"pocketdsi"' -D__TM_GMTOFF=tm_gmtoff -include malloc.h \
  -DPOCKET_QJS_HOST_PROFILE -DPOCKETJS_TARGET_ID='"$(POCKETJS_TARGET)"' -DPOCKETJS_HOST_ABI=$(POCKETJS_HOST_ABI) \
  -fno-strict-aliasing -funsigned-char \
  -I$(BUILD) -I$(PLATFORM) -I$(POCKETJS_PROFILE_DIR) -I$(CONTRACTS) \
  -I$(NATIVE_PROGRAM_INCLUDE) -I$(QUICKJS_FACADE) -I$(GUEST)/include \
  $(if $(APP_NATIVE),-I$(APP_NATIVE)) \
  -isystem $(POCKETJS_QUICKJS_DIR) -isystem $(DEVKITPRO)/libnds/include -isystem $(CALICO)/include
# The platform and program sources must compile without warnings; the facade and
# the application's generated glue are checked with the same flags but not held to them.
OWN_CFLAGS := $(CFLAGS) -Werror
LDFLAGS := -specs=$(CALICO)/share/ds9.specs $(ARCH) -Wl,--gc-sections -Wl,-Map,$(BUILD)/$(TARGET).map

PLATFORM_SOURCES := hooks.c input.c input_source.c display.c present.c bundle.c atomics.c profile.c
PROGRAM_SOURCES := main.c package_source.c
OBJECTS := $(addprefix $(BUILD)/,$(PLATFORM_SOURCES:.c=.o) $(PROGRAM_SOURCES:.c=.o) pocket_qjs_program.o guest.o)
APP_SOURCES := $(if $(APP_NATIVE),$(wildcard $(APP_NATIVE)/*.c) $(wildcard $(APP_NATIVE)/platform/dsi/*.c) $(APP_GEN)/bindings_gen.c)
APP_OBJECTS := $(addprefix $(BUILD)/,$(notdir $(APP_SOURCES:.c=.o)))
QUICKJS_LIB := $(POCKETJS_QUICKJS_DIR)/libquickjs.a
# ds9.ld places input files whose names contain .twl. in the DSi-only load region
# (lma9i, 2.5 MB beside lma9). The runtime archive is merged into one object with
# that name, so its code leaves lma9 to the host and QuickJS.
RUNTIME_TWL := $(BUILD)/pocket_native_program.twl.o

FLAGS_STAMP := $(BUILD)/cflags.stamp
.PHONY: $(FLAGS_STAMP).probe
$(FLAGS_STAMP).probe: | $(BUILD)
	@printf '%s\n' "$(CFLAGS) $(LDFLAGS)" > $(FLAGS_STAMP).new
	@cmp -s $(FLAGS_STAMP).new $(FLAGS_STAMP) || mv $(FLAGS_STAMP).new $(FLAGS_STAMP)
	@rm -f $(FLAGS_STAMP).new
$(FLAGS_STAMP): $(FLAGS_STAMP).probe ;

.DEFAULT_GOAL := all
.PHONY: all clean
all: $(POCKETJS_OUT_DSI)

$(BUILD):
	mkdir -p $@

$(BUILD)/%.o: $(PLATFORM)/%.c $(wildcard $(PLATFORM)/*.h) $(FLAGS_STAMP) | $(BUILD)
	$(CC) $(OWN_CFLAGS) -c $< -o $@

$(BUILD)/%.o: $(CURDIR)/%.c $(wildcard $(CURDIR)/*.h) $(FLAGS_STAMP) | $(BUILD)
	$(CC) $(OWN_CFLAGS) -c $< -o $@

$(BUILD)/pocket_qjs_program.o: $(QUICKJS_FACADE)/pocket_qjs_program.c $(wildcard $(QUICKJS_FACADE)/*.h) $(FLAGS_STAMP) | $(BUILD)
	$(CC) $(CFLAGS) -c $< -o $@

$(BUILD)/guest.o: $(GUEST)/src/guest.c $(wildcard $(GUEST)/include/*.h) $(FLAGS_STAMP) | $(BUILD)
	$(CC) $(CFLAGS) -c $< -o $@

$(BUILD)/%.o: $(APP_NATIVE)/platform/dsi/%.c $(FLAGS_STAMP) | $(BUILD)
	$(CC) $(CFLAGS) -c $< -o $@

$(BUILD)/%.o: $(APP_NATIVE)/%.c $(FLAGS_STAMP) | $(BUILD)
	$(CC) $(CFLAGS) -c $< -o $@

$(BUILD)/bindings_gen.o: $(APP_GEN)/bindings_gen.c $(FLAGS_STAMP) | $(BUILD)
	$(CC) $(CFLAGS) -c $< -o $@

$(RUNTIME_TWL): $(POCKETJS_RUNTIME_LIB) | $(BUILD)
	$(PREFIX)ld -r --whole-archive $< -o $@

$(ELF): $(OBJECTS) $(APP_OBJECTS) $(RUNTIME_TWL) $(QUICKJS_LIB)
	$(CC) $(LDFLAGS) $(OBJECTS) $(APP_OBJECTS) $(RUNTIME_TWL) $(QUICKJS_LIB) \
	  -L$(DEVKITPRO)/libnds/lib -L$(CALICO)/lib -lnds9 -lcalico_ds9 -lm -o $@

$(POCKETJS_OUT_DSI): $(ELF)
	mkdir -p $(dir $@)
	# DSi-exclusive header: -u, -a, -z and -p set the DSi fields, and ndstool marks the unit code 0x03.
	ndstool -c $@ -9 $< -7 $(CALICO)/bin/ds7_maine.elf -b $(CALICO)/share/nds-icon.bmp "PocketJS;DSi host;" \
	  -u 0x00030004 -a 0x00000007 -z 0x80040000 -p 0x00

clean:
	rm -rf $(BUILD)
