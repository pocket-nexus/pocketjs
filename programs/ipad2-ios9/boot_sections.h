/*
 * Boot-time Mach-O section lookup for ipad2-ios9 with ASLR slide support.
 *
 * getsectdata() returns the unslid link-time address. Under -pie on iOS 9, dyld
 * slides the image at load time, so getsectdata() points into unrelated memory.
 * pocket_find_section walks the loaded Mach-O header (&_mh_execute_header) and
 * computes the ASLR slide from __TEXT (fileoff 0) without extra SDK symbols.
 */
#ifndef POCKET_IPAD2_BOOT_SECTIONS_H
#define POCKET_IPAD2_BOOT_SECTIONS_H

#include <stddef.h>
#include <stdint.h>

#define POCKET_MH_MAGIC 0xfeedfaceu
#define POCKET_LC_SEGMENT 0x1u

enum {
  POCKET_SECTION_OK = 0,
  POCKET_SECTION_NO_HEADER = 1,
  POCKET_SECTION_NOT_MACHO32 = 2,
  POCKET_SECTION_BAD_COMMANDS = 3,
  POCKET_SECTION_NO_TEXT = 4,
  POCKET_SECTION_NOT_FOUND = 5,
  POCKET_SECTION_OUT_OF_SEGMENT = 6
};

typedef struct pocket_section {
  const uint8_t *data;
  size_t size;
  uint32_t file_addr;
  uint32_t vmaddr_text;
  uintptr_t slide;
} pocket_section;

static inline uint32_t pocket_read32(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static inline int pocket_name16(const uint8_t *field, const char *name) {
  int i;
  for (i = 0; i < 16; i += 1) {
    if (field[i] != (uint8_t)name[i]) return 0;
    if (name[i] == '\0') return 1;
  }
  return name[16] == '\0';
}

static inline const char *pocket_section_error(int code) {
  switch (code) {
    case POCKET_SECTION_OK: return "ok";
    case POCKET_SECTION_NO_HEADER: return "no mach header";
    case POCKET_SECTION_NOT_MACHO32: return "header is not a 32-bit Mach-O";
    case POCKET_SECTION_BAD_COMMANDS: return "load commands out of bounds";
    case POCKET_SECTION_NO_TEXT: return "no __TEXT segment at file offset 0";
    case POCKET_SECTION_NOT_FOUND: return "section not found";
    case POCKET_SECTION_OUT_OF_SEGMENT: return "section outside its segment";
    default: return "unknown section error";
  }
}

static inline int pocket_find_section(const uint8_t *header, const char *segment, const char *section, pocket_section *out) {
  uint32_t ncmds, sizeofcmds, i, off = 28;
  uint32_t vmaddr_text = 0;
  int has_text = 0;
  if (out == NULL) return POCKET_SECTION_NO_HEADER;
  out->data = NULL;
  out->size = 0;
  out->file_addr = 0;
  out->vmaddr_text = 0;
  out->slide = 0;
  if (header == NULL) return POCKET_SECTION_NO_HEADER;
  if (pocket_read32(header) != POCKET_MH_MAGIC) return POCKET_SECTION_NOT_MACHO32;
  ncmds = pocket_read32(header + 16);
  sizeofcmds = pocket_read32(header + 20);
  if (sizeofcmds > 0x100000u) return POCKET_SECTION_BAD_COMMANDS;
  for (i = 0; i < ncmds; i += 1) {
    uint32_t cmd, size;
    if (off + 8 > 28 + sizeofcmds) return POCKET_SECTION_BAD_COMMANDS;
    cmd = pocket_read32(header + off);
    size = pocket_read32(header + off + 4);
    if (size < 8 || off + size > 28 + sizeofcmds) return POCKET_SECTION_BAD_COMMANDS;
    if (cmd == POCKET_LC_SEGMENT && size >= 56 && pocket_name16(header + off + 8, "__TEXT") && pocket_read32(header + off + 32) == 0) {
      vmaddr_text = pocket_read32(header + off + 24);
      has_text = 1;
    }
    off += size;
  }
  if (!has_text) return POCKET_SECTION_NO_TEXT;
  out->vmaddr_text = vmaddr_text;
  out->slide = (uintptr_t)header - (uintptr_t)vmaddr_text;
  off = 28;
  for (i = 0; i < ncmds; i += 1) {
    uint32_t cmd = pocket_read32(header + off);
    uint32_t size = pocket_read32(header + off + 4);
    if (cmd == POCKET_LC_SEGMENT && size >= 56 && pocket_name16(header + off + 8, segment)) {
      uint32_t vmaddr = pocket_read32(header + off + 24);
      uint32_t vmsize = pocket_read32(header + off + 28);
      uint32_t nsects = pocket_read32(header + off + 48);
      uint32_t s;
      if (nsects > (size - 56u) / 68u) return POCKET_SECTION_BAD_COMMANDS;
      for (s = 0; s < nsects; s += 1) {
        const uint8_t *sec = header + off + 56 + s * 68;
        if (pocket_name16(sec, section) && pocket_name16(sec + 16, segment)) {
          uint32_t addr = pocket_read32(sec + 32);
          uint32_t len = pocket_read32(sec + 36);
          if (addr < vmaddr || len > vmsize || addr - vmaddr > vmsize - len || addr < vmaddr_text) {
            return POCKET_SECTION_OUT_OF_SEGMENT;
          }
          out->file_addr = addr;
          out->size = len;
          out->data = header + (addr - vmaddr_text);
          return POCKET_SECTION_OK;
        }
      }
    }
    off += size;
  }
  return POCKET_SECTION_NOT_FOUND;
}

static inline long pocket_check_js(const uint8_t *js, size_t size, size_t *nul) {
  size_t i, n = size;
  if (js == NULL || size == 0) return -1;
  if (js[n - 1] == 0) n -= 1;
  if (n == 0) return -1;
  for (i = 0; i < n; i += 1) {
    if (js[i] == 0) {
      if (nul) *nul = i;
      return -1;
    }
  }
  return (long)n;
}

#endif
