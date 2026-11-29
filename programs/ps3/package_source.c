#include "package_source.h"
#include <limits.h>
#include <stdlib.h>
#include <string.h>

int pocket_ps3_package_source_open_file(pocket_ps3_package_source *source, const char *path) {
  if (!source || !path || source->file || source->memory) return POCKET_STATUS_INVALID;
  *source = (pocket_ps3_package_source){0};
  FILE *file = fopen(path, "rb");
  if (!file) return POCKET_STATUS_FAILED;
  if (fseek(file, 0, SEEK_END)) { fclose(file); return POCKET_STATUS_FAILED; }
  long length = ftell(file);
  if (length < 0 || fseek(file, 0, SEEK_SET)) {
    fclose(file);
    return POCKET_STATUS_FAILED;
  }
  source->file = file;
  source->length = (size_t)length;
  return POCKET_STATUS_OK;
}

int pocket_ps3_package_source_open_memory(pocket_ps3_package_source *source, uint8_t *bytes, size_t length) {
  if (!source || !bytes || !length || source->file || source->memory) return POCKET_STATUS_INVALID;
  *source = (pocket_ps3_package_source){0};
  source->memory = bytes;
  source->length = length;
  return POCKET_STATUS_OK;
}

void pocket_ps3_package_source_close(pocket_ps3_package_source *source) {
  if (!source) return;
  if (source->file) fclose(source->file);
  free(source->memory);
  *source = (pocket_ps3_package_source){0};
}

static int32_t source_length(void *context, size_t *out) {
  pocket_ps3_package_source *source = context;
  if (!source || (!source->file && !source->memory) || !out) return POCKET_STATUS_INVALID;
  *out = source->length;
  return POCKET_STATUS_OK;
}

static int32_t source_range(void *context, size_t offset, uint8_t *bytes,
                            size_t capacity, size_t *read) {
  pocket_ps3_package_source *source = context;
  if (!source || (!source->file && !source->memory) || !read || (capacity && !bytes))
    return POCKET_STATUS_INVALID;
  *read = 0;
  if (offset > source->length) return POCKET_STATUS_INVALID;
  size_t wanted = source->length - offset;
  if (wanted > capacity) wanted = capacity;
  if (!wanted) return POCKET_STATUS_OK;

  if (source->memory) {
    memcpy(bytes, source->memory + offset, wanted);
    *read = wanted;
    return POCKET_STATUS_OK;
  }

  if (offset > (size_t)LONG_MAX) return POCKET_STATUS_INVALID;
  if (fseek(source->file, (long)offset, SEEK_SET)) return POCKET_STATUS_FAILED;
  size_t actual = fread(bytes, 1, wanted, source->file);
  if (actual != wanted || ferror(source->file)) return POCKET_STATUS_FAILED;
  *read = actual;
  return POCKET_STATUS_OK;
}

const pocket_package_source_v1 *pocket_ps3_package_source_vtable(void) {
  static const pocket_package_source_v1 api = {
    sizeof api, source_length, NULL, source_range, NULL, NULL
  };
  return &api;
}
