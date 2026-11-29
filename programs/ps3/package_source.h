#pragma once
#include <pocket_runtime.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>

typedef struct {
  FILE *file;
  uint8_t *memory;
  size_t length;
} pocket_ps3_package_source;

int pocket_ps3_package_source_open_file(pocket_ps3_package_source *source, const char *path);
int pocket_ps3_package_source_open_memory(pocket_ps3_package_source *source, uint8_t *bytes, size_t length);
void pocket_ps3_package_source_close(pocket_ps3_package_source *source);
const pocket_package_source_v1 *pocket_ps3_package_source_vtable(void);
