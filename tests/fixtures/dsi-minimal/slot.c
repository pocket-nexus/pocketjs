/* Reads the bundle slot the way the device does, from an object whose slot the
 * test patched with tools/repack/dsi.ts. `slot.c --expect FILE` requires the slot
 * to hold FILE's bytes; `slot.c --empty` requires the slot to report no bundle. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "bundle.h"

static unsigned char *read_all(const char *path, size_t *length) {
  FILE *file = fopen(path, "rb");
  if (!file) return NULL;
  fseek(file, 0, SEEK_END);
  long size = ftell(file);
  fseek(file, 0, SEEK_SET);
  unsigned char *bytes = malloc(size ? (size_t)size : 1);
  if (!bytes || fread(bytes, 1, (size_t)size, file) != (size_t)size) { fclose(file); return NULL; }
  fclose(file);
  *length = (size_t)size;
  return bytes;
}

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  const uint8_t *bytes = NULL;
  size_t length = 0;
  int present = pocket_dsi_bundle_view(&bytes, &length);
  if (!strcmp(argv[1], "--empty")) return argc == 2 && !present ? 0 : 3;
  if (argc != 3 || strcmp(argv[1], "--expect") != 0) return 2;
  size_t expected_length = 0;
  unsigned char *expected = read_all(argv[2], &expected_length);
  if (!expected) return 4;
  int ok = present && length == expected_length && !memcmp(bytes, expected, length);
  free(expected);
  return ok ? 0 : 5;
}
