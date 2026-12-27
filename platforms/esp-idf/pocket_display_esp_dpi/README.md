# pocket_display_esp_dpi

**A MIPI-DSI DPI panel scans one RGB565 framebuffer out of PSRAM; this
driver places a picture inside it.** The runtime renders strips into two
internal DMA staging buffers (`width × strip_rows × 2 × 2` bytes, within
`frame_buffer_budget`). Flush copies each damaged rectangle of a strip into
the framebuffer: whole panel rows of an upright picture through the
program's `copy` GDMA channel, everything else through the PPA SRM engine,
which turns a landscape picture 90 degrees counter-clockwise onto a portrait
panel (`turned`), turns the picture a further 180 degrees for a panel mounted
upside down (`half_turn`) and scales it by the integer `scale`. Screen
`(x, y)` lands on panel `(y, panel_height - 1 - x)` when turned,
`(panel_width - 1 - x, panel_height - 1 - y)` with `half_turn` and
`(panel_width - 1 - y, x)` with both. The picture lands at
`origin_x, origin_y` on the screen as the picture is oriented; the program
owns every pixel outside it.

The descriptor advertises double buffering with pipelined acquire, partial
refresh, device rotation and scaling when they apply, and a row quantum of
`row_alignment` raster rows. **A turned strip presented by the PPA must be at
least 8 raster rows tall:** the PPA stops completing 90-degree presents of
blocks 4 or 6 raster rows tall while the panel scans out (measured on an
ESP32-P4 rev 1.3; 2 and 8 to 28 rows complete). Every strip holds a multiple
of the rows that span whole 128-byte cache lines, so PPA operands start and
end on a line: four 1184-byte rows at 592 pixels wide, one 1280-byte row at
640; a turned strip's quantum is the smallest multiple of that count and of 8.

At a scale above 1 the PPA interpolates between neighbouring pixels, so the
descriptor declares `POCKET_DISPLAY_FILTERED_SCALING` and the runtime grows
damage by one pixel.

**The driver moves pixels that only changed place**
(`POCKET_DISPLAY_RETAINED_MOVE`): the runtime's damage planner finds content
that moved between two frames, such as a scrolled list, and renders what
remains.

- **With two framebuffers** and ESP-IDF 6.2 or later, `move_pixels` copies
  from the framebuffer the panel scans into the one being written, at the
  move's offset (`POCKET_DISPLAY_SHOWN_COPY`). The runtime also asks for the
  pixels that did not change but that the written framebuffer lacks, with a
  zero offset, instead of rendering them. The DMA2D does the copies in pieces
  of 128 panel rows on a task of the driver, while the renderer draws. A flush
  waits for the pieces its rectangles overlap, and `flip.show` for all of
  them. No `move_copy` channel is needed.
- **With one framebuffer**, source and destination overlap in the same memory.
  Whole panel rows move through `move_copy` (a second GDMA channel), in the
  order that keeps unread source rows; a picture with `half_turn` moves the
  rows the opposite way on the panel. Other blocks, such as a vertical scroll
  of a landscape picture on a portrait panel, move in bands through both
  staging buffers with the DMA2D, which reads the next band while it writes
  this one. The move completes before the frame's first present.

Before ESP-IDF 6.2 the DMA2D has no public interface: the driver moves whole
panel rows and returns `POCKET_STATUS_UNSUPPORTED` for other blocks, which the
runtime repaints. On an ESP32-P4 with 200 MHz PSRAM the DMA2D copies 520x880
pixels from one framebuffer to the other in 7.4 ms, the PPA in 22 ms.

**With `back_framebuffer` the panel has two framebuffers and the driver
flips between them.** A frame's moves and presents write the framebuffer the
panel does not scan. The driver reports one buffer identity for each
framebuffer, so the runtime knows what each holds: it repaints what changed
since the last frame, and copies from the shown framebuffer, or repaints when
it cannot, what changed in the frame before it. The wait for the frame's last strip calls `flip.show` with the
written framebuffer, and the program makes the panel scan it from its next
refresh; the other framebuffer becomes the target, and the first move or
present into it calls `flip.wait_shown`, which blocks until the panel has
stopped reading it. One scan of the panel then reads the rows of one frame.
The runtime keeps one strip in flight while it renders the next, so the wait
that leaves no strip acquired or in flight is the frame's last; a frame that
moved pixels and presented nothing is shown when the next frame starts, and
a frame whose present failed is not shown. On an ESP-IDF DPI panel created
with `num_fbs = 2`, `show` is `esp_lcd_panel_draw_bitmap` with a pointer
into the framebuffer, and `on_frame_buf_complete` reports the refresh
`wait_shown` waits for.

`pocket_display_esp_dpi_set_overlay` hands the driver one square ARGB8888
face at a picture position (the program's home ball). Flush blends the face
once over the bounds of the rectangles it presents, which may overlap, so the
framebuffer keeps the overlay wherever the picture changed under it, and the
display's
`host_damage` reports the overlay's rectangle when its face changes and, after
a move that carried its pixels, where they were and where they landed; the
runtime adds those rectangles to the frame's plan. Each of two framebuffers
has its own rectangles: a changed face is reported once for each. A face of `NULL` or size 0
removes the overlay and reports its last rectangle once.

A wait longer than 1000 ms fails and keeps that buffer reserved until its
presents land. `pocket_display_esp_dpi_invalidate` follows external writes
inside the picture; `pocket_display_esp_dpi_staging` lends a staging buffer
to the program between frames.
