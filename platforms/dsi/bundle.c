#include "bundle.h"
#include <stdint.h>

_Static_assert(sizeof POCKET_DSI_BUNDLE_MAGIC - 1 == 8, "the slot magic is eight bytes");

typedef struct {
  char magic[8];
  uint32_t capacity;
  uint32_t length;
  uint8_t bytes[POCKET_DSI_BUNDLE_CAPACITY];
} pocket_dsi_bundle_slot_t;

/* Read-only data in the ARM9 image, so tools/repack/dsi.ts can patch the ROM in
 * place. It is volatile because the patch changes the initializer's bytes, and a
 * const object's initializer would otherwise be folded into the code at compile
 * time: a constant length of zero, whatever the ROM holds. */
__attribute__((used, aligned(4))) const volatile pocket_dsi_bundle_slot_t pocket_dsi_bundle_slot = {
  .magic = {'P', 'K', 'B', 'U', 'N', 'D', 'L', '1'},
  .capacity = POCKET_DSI_BUNDLE_CAPACITY,
  .length = 0,
};

int pocket_dsi_bundle_view(const uint8_t **bytes, size_t *length) {
  if (!bytes || !length) return 0;
  const volatile pocket_dsi_bundle_slot_t *slot = &pocket_dsi_bundle_slot;
  const char *magic = POCKET_DSI_BUNDLE_MAGIC;
  for (size_t i = 0; i < sizeof slot->magic; i++)
    if (slot->magic[i] != magic[i]) return 0;
  uint32_t capacity = slot->capacity;
  uint32_t bundle_length = slot->length;
  if (capacity != POCKET_DSI_BUNDLE_CAPACITY || bundle_length > POCKET_DSI_BUNDLE_CAPACITY || bundle_length == 0)
    return 0;
  *bytes = (const uint8_t *)slot->bytes;
  *length = bundle_length;
  return 1;
}
