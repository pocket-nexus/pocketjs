#ifndef POCKET_DSI_PACKAGE_SOURCE_H
#define POCKET_DSI_PACKAGE_SOURCE_H
#include <pocket_runtime.h>
#include <stddef.h>
#include <stdint.h>

/* A package held in memory: the bundle in the ROM's slot on the device, or bytes
 * the host test read from a file. The bytes must outlive the program, which
 * borrows them for its whole life. */
typedef struct {
  const uint8_t *bytes;
  size_t length;
} pocket_dsi_memory_source;

/* The context is a pocket_dsi_memory_source. Reads are bounds-checked copies. */
const pocket_package_source_v1 *pocket_dsi_memory_source_vtable(void);

#endif
