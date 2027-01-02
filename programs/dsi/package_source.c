#include "package_source.h"
#include <string.h>

static int32_t length(void *context, size_t *out) {
  const pocket_dsi_memory_source *source = context;
  if (!source || !out) return POCKET_STATUS_INVALID;
  *out = source->length;
  return POCKET_STATUS_OK;
}

static int32_t range(void *context, size_t offset, uint8_t *bytes,
                     size_t capacity, size_t *read) {
  const pocket_dsi_memory_source *source = context;
  if (!source || !read || (capacity && !bytes) || offset > source->length)
    return POCKET_STATUS_INVALID;
  size_t wanted = source->length - offset;
  if (wanted > capacity) wanted = capacity;
  if (wanted) memcpy(bytes, source->bytes + offset, wanted);
  *read = wanted;
  return POCKET_STATUS_OK;
}

const pocket_package_source_v1 *pocket_dsi_memory_source_vtable(void) {
  static const pocket_package_source_v1 api = {sizeof api, length, NULL, range, NULL, NULL};
  return &api;
}
