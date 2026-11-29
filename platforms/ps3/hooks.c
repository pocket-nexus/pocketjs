#include <pocket_runtime.h>
#include <malloc.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define POCKET_PS3_LOG_PATH "/dev_hdd0/tmp/pocketjs.log"

static void ps3_log_append(const char *prefix, const char *message, size_t length) {
  FILE *fp = fopen(POCKET_PS3_LOG_PATH, "a");
  if (!fp) return;
  if (prefix) fputs(prefix, fp);
  if (message && length) fwrite(message, 1, length, fp);
  if (!length || message[length - 1] != '\n') fputc('\n', fp);
  fflush(fp);
  fclose(fp);
}

void *pocket_host_alloc(size_t size, size_t alignment) {
  size_t n = size ? size : 1;
  return alignment <= 16 ? malloc(n) : memalign(alignment, n);
}

void *pocket_host_realloc(void *pointer, size_t old_size, size_t alignment,
                          size_t new_size) {
  size_t n = new_size ? new_size : 1;
  if (alignment <= 16) return realloc(pointer, n);
  void *out = pocket_host_alloc(n, alignment);
  if (!out) return NULL;
  if (pointer) memcpy(out, pointer, old_size < new_size ? old_size : new_size);
  free(pointer);
  return out;
}

void pocket_host_free(void *pointer, size_t size, size_t alignment) {
  (void)size;
  (void)alignment;
  free(pointer);
}

void pocket_host_panic(const char *message, size_t length) {
  ps3_log_append("[PANIC] ", message, length);
  if (message && length) fwrite(message, 1, length, stderr);
  abort();
}

void pocket_host_log(int32_t level, const char *message, size_t length) {
  (void)level;
  ps3_log_append("[LOG] ", message, length);
  if (message && length) fwrite(message, 1, length, stderr);
}

void pocket_host_boot_stage(int32_t stage) {
  char buf[48];
  int n = snprintf(buf, sizeof buf, "boot_stage=%d", (int)stage);
  if (n > 0) ps3_log_append("[BOOT] ", buf, (size_t)n);
}
