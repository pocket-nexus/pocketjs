#ifndef POCKET_DSI_BUNDLE_H
#define POCKET_DSI_BUNDLE_H
#include <stddef.h>
#include <stdint.h>

/* The application bundle slot. The generic ROM carries it empty, and
 * `bun tools/pocket.ts pack --target dsi` writes the application's bundle into the
 * ROM (tools/repack/dsi.ts), so one runtime serves every application without a
 * relink. The slot is a 16-byte header and POCKET_DSI_BUNDLE_CAPACITY bytes of
 * bundle: the magic, then the capacity and the bundle's length, both little-endian
 * u32. tools/repack/dsi.ts writes the same layout; its tests check the constants
 * here against that file. */
#define POCKET_DSI_BUNDLE_MAGIC "PKBUNDL1"
#define POCKET_DSI_BUNDLE_CAPACITY (512u * 1024u)
#define POCKET_DSI_BUNDLE_HEADER_BYTES 16u

/* 1 and the bundle's bytes when the slot holds one, 0 when it is empty or damaged. */
int pocket_dsi_bundle_view(const uint8_t **bytes, size_t *length);

#endif
