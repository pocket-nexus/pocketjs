# File-loaded PocketJS PS3 runtime with closed-loop TCP hot-reload debug shell.
# Invoked inside the ps3dev container by tools/build/programs/ps3.ts.
POCKETJS_ROOT          ?= $(abspath $(CURDIR)/../..)
PLATFORM               := $(POCKETJS_ROOT)/platforms/ps3
GUEST                  := $(POCKETJS_ROOT)/engine/guest-quickjs
NATIVE_QUICKJS         := $(POCKETJS_ROOT)/programs/native/quickjs
NATIVE_PROGRAM_INCLUDE := $(POCKETJS_ROOT)/programs/native/runtime/include
CONTRACTS              := $(POCKETJS_ROOT)/contracts/generated

BUILD                  := $(POCKETJS_BUILD_DIR)
RUST_LIB               := $(POCKETJS_RUNTIME_LIB)
QJS_DIR                := $(POCKETJS_QUICKJS_DIR)
OUT_EBOOT              := $(POCKETJS_OUT_EBOOT)
OUT_PKG                := $(POCKETJS_OUT_PKG)

TARGET                 := pocketjs-ps3
TITLE                  ?= PocketJS
APPID                  ?= POCKETJS1
CONTENTID              ?= UP0001-$(APPID)_00-0000000000000000
POCKETJS_TARGET        ?= ps3-runtime
POCKETJS_HOST_ABI      ?= 12

include $(PSL1GHT)/ppu_rules

ARCH     := -mcpu=cell $(MACHDEP)
INCLUDES := -I$(BUILD) -I$(CONTRACTS) -I$(PLATFORM) -I$(GUEST)/include \
            -I$(NATIVE_QUICKJS) -I$(NATIVE_PROGRAM_INCLUDE) \
            -isystem $(QJS_DIR) $(LIBPSL1GHT_INC)

CFLAGS   := -Wall -Wextra -Werror -O2 -g -std=gnu11 $(ARCH) -DPOCKET_QJS_BELLARD $(INCLUDES)
LDFLAGS  := $(ARCH) -Wl,--gc-sections -Wl,-Map,$(BUILD)/$(TARGET).map
LIBS     := $(LIBPSL1GHT_LIB) -lrsx -lgcm_sys -lio -lsysutil -lnet -lsysmodule -lrt -llv2 -lm

OBJECTS  := $(addprefix $(BUILD)/,main.o package_source.o hooks.o display.o input.o devshell.o canonical_guest.o qjs_program.o)
ELF      := $(BUILD)/$(TARGET).elf
STRIPPED := $(BUILD)/$(TARGET).stripped.elf

.DEFAULT_GOAL := all
.PHONY: all eboot pkg

all: $(OUT_EBOOT) $(OUT_PKG)

$(BUILD):
	mkdir -p $@

$(BUILD)/main.o: $(CURDIR)/main.c $(CURDIR)/package_source.h $(PLATFORM)/display.h $(PLATFORM)/input.h $(PLATFORM)/devshell.h $(BUILD)/pocket_profile.h | $(BUILD)
	$(CC) $(CFLAGS) -DPOCKETJS_HOST_ABI=$(POCKETJS_HOST_ABI) -c $< -o $@

$(BUILD)/package_source.o: $(CURDIR)/package_source.c $(CURDIR)/package_source.h | $(BUILD)
	$(CC) $(CFLAGS) -c $< -o $@

$(BUILD)/hooks.o: $(PLATFORM)/hooks.c | $(BUILD)
	$(CC) $(CFLAGS) -c $< -o $@

$(BUILD)/display.o: $(PLATFORM)/display.c $(PLATFORM)/display.h | $(BUILD)
	$(CC) $(CFLAGS) -c $< -o $@

$(BUILD)/input.o: $(PLATFORM)/input.c $(PLATFORM)/input.h | $(BUILD)
	$(CC) $(CFLAGS) -c $< -o $@

$(BUILD)/devshell.o: $(PLATFORM)/devshell.c $(PLATFORM)/devshell.h | $(BUILD)
	$(CC) $(CFLAGS) -c $< -o $@

$(BUILD)/canonical_guest.o: $(GUEST)/src/guest.c | $(BUILD)
	$(CC) $(CFLAGS) -c $< -o $@

$(BUILD)/qjs_program.o: $(NATIVE_QUICKJS)/pocket_qjs_program.c | $(BUILD)
	$(CC) $(CFLAGS) -DPOCKET_QJS_HOST_PROFILE -DPOCKETJS_TARGET_ID='"$(POCKETJS_TARGET)"' -DPOCKETJS_HOST_ABI=$(POCKETJS_HOST_ABI) -c $< -o $@

$(ELF): $(OBJECTS) $(RUST_LIB) $(QJS_DIR)/libquickjs.a
	$(CC) $(LDFLAGS) $(OBJECTS) $(RUST_LIB) $(QJS_DIR)/libquickjs.a $(LIBS) -o $@

$(STRIPPED): $(ELF)
	$(STRIP) $< -o $@
	$(SPRX) $@

$(OUT_EBOOT): $(STRIPPED)
	mkdir -p $(dir $@)
	$(FSELF_NPDRM) $< $@

$(OUT_PKG): $(OUT_EBOOT)
	mkdir -p $(BUILD)/pkg/USRDIR $(dir $@)
	cp $(OUT_EBOOT) $(BUILD)/pkg/USRDIR/EBOOT.BIN
	cp $(ICON0) $(BUILD)/pkg/ICON0.PNG
	@if [ -n "$(POCKETJS_BUNDLE_FILE)" ] && [ -f "$(POCKETJS_BUNDLE_FILE)" ]; then cp "$(POCKETJS_BUNDLE_FILE)" $(BUILD)/pkg/USRDIR/app.pkb; fi
	$(SFO) --title "$(TITLE)" --appid "$(APPID)" -f $(SFOXML) $(BUILD)/pkg/PARAM.SFO
	$(PKG) --contentid $(CONTENTID) $(BUILD)/pkg/ $@ >/dev/null
