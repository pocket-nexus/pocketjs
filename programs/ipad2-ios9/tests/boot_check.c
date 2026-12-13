/*
 * Host-side check for the linked armv7 Mach-O executable: verifies that pocket_find_section
 * locates __DATA,__pocket_js and __DATA,__pocket_pak with an arbitrary ASLR slide.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "../boot_sections.h"

static uint8_t *read_all(const char *path, size_t *size_out) {
  FILE *f = fopen(path, "rb");
  long n;
  uint8_t *buf;
  if (!f) return NULL;
  if (fseek(f, 0, SEEK_END) != 0 || (n = ftell(f)) < 0 || fseek(f, 0, SEEK_SET) != 0) {
    fclose(f);
    return NULL;
  }
  buf = (uint8_t *)malloc((size_t)n);
  if (!buf || fread(buf, 1, (size_t)n, f) != (size_t)n) {
    free(buf);
    fclose(f);
    return NULL;
  }
  fclose(f);
  *size_out = (size_t)n;
  return buf;
}

int main(int argc, char **argv) {
  size_t exe_n = 0, js_n = 0, pak_n = 0;
  uint8_t *exe, *js, *pak;
  pocket_section sec_js, sec_pak;
  size_t nul_pos = 0;
  long clean_js_len;

  if (argc != 4) {
    fprintf(stderr, "usage: %s <armv7-exe> <app.js.bin> <app.pak>\n", argv[0]);
    return 2;
  }
  exe = read_all(argv[1], &exe_n);
  js = read_all(argv[2], &js_n);
  pak = read_all(argv[3], &pak_n);
  if (!exe || !js || !pak) {
    fprintf(stderr, "boot_check: failed to read input files\n");
    return 1;
  }
  if (pocket_find_section(exe, "__DATA", "__pocket_js", &sec_js) != POCKET_SECTION_OK) {
    fprintf(stderr, "boot_check: __DATA,__pocket_js not found\n");
    return 1;
  }
  if (pocket_find_section(exe, "__DATA", "__pocket_pak", &sec_pak) != POCKET_SECTION_OK) {
    fprintf(stderr, "boot_check: __DATA,__pocket_pak not found\n");
    return 1;
  }
  if (sec_js.size != js_n || memcmp(sec_js.data, js, js_n) != 0) {
    fprintf(stderr, "boot_check: __pocket_js bytes mismatch\n");
    return 1;
  }
  if (sec_pak.size != pak_n || memcmp(sec_pak.data, pak, pak_n) != 0) {
    fprintf(stderr, "boot_check: __pocket_pak bytes mismatch\n");
    return 1;
  }
  clean_js_len = pocket_check_js(sec_js.data, sec_js.size, &nul_pos);
  if (clean_js_len < 0) {
    fprintf(stderr, "boot_check: invalid JS payload (interior NUL at %zu)\n", nul_pos);
    return 1;
  }
  printf("boot_check: OK (js=%ld bytes, pak=%zu bytes)\n", clean_js_len, sec_pak.size);
  free(exe);
  free(js);
  free(pak);
  return 0;
}
