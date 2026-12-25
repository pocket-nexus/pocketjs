#include "devshell.h"
#include <arpa/inet.h>
#include <net/net.h>
#include <net/poll.h>
#include <net/socket.h>
#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define DEVSHELL_MAX_BUNDLE (16u * 1024u * 1024u)
#define DEVSHELL_LOG_PATH   "/dev_hdd0/tmp/pocketjs.log"

static int send_all(int fd, const void *buf, size_t len) {
  const uint8_t *p = (const uint8_t *)buf;
  size_t sent = 0;
  while (sent < len) {
    ssize_t n = netSend(fd, p + sent, len - sent, 0);
    if (n <= 0) return -1;
    sent += (size_t)n;
  }
  return 0;
}

static int recv_all(int fd, void *buf, size_t len) {
  uint8_t *p = (uint8_t *)buf;
  size_t got = 0;
  while (got < len) {
    ssize_t n = netRecv(fd, p + got, len - got, 0);
    if (n <= 0) return -1;
    got += (size_t)n;
  }
  return 0;
}

static int recv_line(int fd, char *out, size_t cap) {
  size_t pos = 0;
  while (pos + 1 < cap) {
    char c = 0;
    ssize_t n = netRecv(fd, &c, 1, 0);
    if (n <= 0) return -1;
    if (c == '\n') break;
    if (c != '\r') out[pos++] = c;
  }
  out[pos] = '\0';
  return (int)pos;
}

static void json_escape(const char *src, char *dst, size_t cap) {
  size_t out = 0;
  if (!src) {
    if (cap) dst[0] = '\0';
    return;
  }
  for (size_t i = 0; src[i] && out + 2 < cap; i++) {
    unsigned char c = (unsigned char)src[i];
    if (c == '"' || c == '\\') {
      dst[out++] = '\\';
      dst[out++] = (char)c;
    } else if (c == '\n') {
      dst[out++] = '\\';
      dst[out++] = 'n';
    } else if (c == '\r') {
      dst[out++] = '\\';
      dst[out++] = 'r';
    } else if (c >= 0x20) {
      dst[out++] = (char)c;
    }
  }
  if (cap) dst[out] = '\0';
}

int pocket_ps3_devshell_init(pocket_ps3_devshell *shell, uint16_t port) {
  memset(shell, 0, sizeof *shell);
  shell->listen_fd = -1;
  for (unsigned i = 0; i < 4; i++) {
    shell->inject_axes[i] = (pocket_axis_sample){
      .struct_size = sizeof shell->inject_axes[i],
      .axis = i,
      .value = 128.0f,
    };
  }

  if (netInitialize() < 0) return -1;
  shell->net_ready = true;

  int fd = netSocket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (fd < 0) return -1;

  int one = 1;
  netSetSockOpt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
  netSetSockOpt(fd, SOL_SOCKET, SO_NBIO, &one, sizeof one);

  struct sockaddr_in addr;
  memset(&addr, 0, sizeof addr);
  addr.sin_len = sizeof addr;
  addr.sin_family = AF_INET;
  addr.sin_port = htons(port ? port : POCKET_PS3_DEVSHELL_PORT);
  addr.sin_addr.s_addr = htonl(INADDR_ANY);

  if (netBind(fd, (const struct sockaddr *)&addr, sizeof addr) < 0 ||
      netListen(fd, 4) < 0) {
    netClose(fd);
    return -1;
  }

  shell->listen_fd = fd;
  shell->active = true;
  return 0;
}

static void handle_client(pocket_ps3_devshell *shell,
                          int client_fd,
                          const pocket_ps3_devshell_state *state,
                          const pocket_ps3_devshell_callbacks *callbacks) {
  int zero = 0;
  netSetSockOpt(client_fd, SOL_SOCKET, SO_NBIO, &zero, sizeof zero);

  char line[256];
  if (recv_line(client_fd, line, sizeof line) < 0) return;

  char resp[768];
  if (strcmp(line, "PING") == 0 || strcmp(line, "STATUS") == 0) {
    char err_esc[256];
    json_escape(state->last_error, err_esc, sizeof err_esc);
    int n = snprintf(
      resp, sizeof resp,
      "{\"ok\":true,\"profile\":\"%s\",\"renderer\":\"rsx\",\"tv\":[%u,%u],\"viewport\":[%u,%u],"
      "\"frame\":%u,\"reloads\":%u,\"vertices\":%u,\"commands\":%u,"
      "\"bundleBytes\":%lu,\"running\":%s,\"error\":\"%s\"}\n",
      state->profile_id ? state->profile_id : "",
      (unsigned)state->tv_width, (unsigned)state->tv_height,
      (unsigned)state->view_width, (unsigned)state->view_height,
      (unsigned)state->frame, (unsigned)state->reloads,
      (unsigned)state->vertices, (unsigned)state->commands,
      (unsigned long)state->bundle_bytes,
      state->app_running ? "true" : "false",
      err_esc);
    if (n > 0) send_all(client_fd, resp, (size_t)n);
    return;
  }

  if (strcmp(line, "SHOT") == 0) {
    if (!state->last_pixels || !state->shot_width || !state->shot_height || !state->shot_stride) {
      const char *err = "{\"ok\":false,\"error\":\"no frame rendered yet\"}\n";
      send_all(client_fd, err, strlen(err));
      return;
    }
    uint32_t byte_len = state->shot_stride * state->shot_height;
    uint32_t hdr[5];
    memcpy(&hdr[0], state->pixels_argb ? "PJSA" : "PJSB", 4);
    hdr[1] = htonl(state->shot_width);
    hdr[2] = htonl(state->shot_height);
    hdr[3] = htonl(state->shot_stride);
    hdr[4] = htonl(byte_len);
    if (send_all(client_fd, hdr, sizeof hdr) == 0) {
      send_all(client_fd, state->last_pixels, byte_len);
    }
    return;
  }

  if (strcmp(line, "LOG") == 0) {
    FILE *fp = fopen(DEVSHELL_LOG_PATH, "rb");
    if (!fp) {
      const char *hdr = "OK 0\n";
      send_all(client_fd, hdr, strlen(hdr));
      return;
    }
    fseek(fp, 0, SEEK_END);
    long sz = ftell(fp);
    if (sz < 0) sz = 0;
    fseek(fp, 0, SEEK_SET);
    int n = snprintf(resp, sizeof resp, "OK %ld\n", sz);
    if (n > 0 && send_all(client_fd, resp, (size_t)n) == 0 && sz > 0) {
      uint8_t chunk[4096];
      long left = sz;
      while (left > 0) {
        size_t want = left > (long)sizeof chunk ? sizeof chunk : (size_t)left;
        size_t got = fread(chunk, 1, want, fp);
        if (!got) break;
        if (send_all(client_fd, chunk, got) != 0) break;
        left -= (long)got;
      }
    }
    fclose(fp);
    return;
  }

  if (strncmp(line, "INPUT ", 6) == 0) {
    unsigned int btn = 0, lx = 128, ly = 128, rx = 128, ry = 128, frames = 1;
    int parsed = sscanf(line + 6, "%x %u %u %u %u %u", &btn, &lx, &ly, &rx, &ry, &frames);
    if (parsed < 1) {
      const char *err = "{\"ok\":false,\"error\":\"usage: INPUT <hex_buttons> [lx ly rx ry frames]\"}\n";
      send_all(client_fd, err, strlen(err));
      return;
    }
    if (frames < 1) frames = 1;
    if (frames > 600) frames = 600;
    shell->inject_buttons = (uint32_t)btn;
    shell->inject_axes[0].value = (float)(lx & 0xFF);
    shell->inject_axes[1].value = (float)(ly & 0xFF);
    shell->inject_axes[2].value = (float)(rx & 0xFF);
    shell->inject_axes[3].value = (float)(ry & 0xFF);
    shell->inject_remaining = frames;
    int n = snprintf(resp, sizeof resp, "{\"ok\":true,\"queued\":%u,\"buttons\":%u}\n", frames, btn);
    if (n > 0) send_all(client_fd, resp, (size_t)n);
    return;
  }

  if (strncmp(line, "RELOAD ", 7) == 0) {
    unsigned long len = 0;
    char mode[16] = "save";
    int parsed = sscanf(line + 7, "%lu %15s", &len, mode);
    if (parsed < 1 || len == 0 || len > DEVSHELL_MAX_BUNDLE) {
      const char *err = "{\"ok\":false,\"error\":\"invalid bundle size\"}\n";
      send_all(client_fd, err, strlen(err));
      return;
    }
    uint8_t *buf = (uint8_t *)malloc((size_t)len);
    if (!buf) {
      const char *err = "{\"ok\":false,\"error\":\"out of memory\"}\n";
      send_all(client_fd, err, strlen(err));
      return;
    }
    if (recv_all(client_fd, buf, (size_t)len) != 0) {
      free(buf);
      const char *err = "{\"ok\":false,\"error\":\"truncated bundle transfer\"}\n";
      send_all(client_fd, err, strlen(err));
      return;
    }
    bool persist = (strcmp(mode, "ram") != 0);
    char err_msg[256] = {0};
    int rc = -1;
    if (callbacks && callbacks->on_reload) {
      rc = callbacks->on_reload(callbacks->ctx, buf, (size_t)len, persist, err_msg, sizeof err_msg);
    } else {
      free(buf);
      snprintf(err_msg, sizeof err_msg, "reload callback missing");
    }
    if (rc == 0) {
      int n = snprintf(resp, sizeof resp,
                       "{\"ok\":true,\"bundleBytes\":%lu,\"persisted\":%s}\n",
                       len, persist ? "true" : "false");
      if (n > 0) send_all(client_fd, resp, (size_t)n);
    } else {
      char err_esc[256];
      json_escape(err_msg[0] ? err_msg : "reload failed", err_esc, sizeof err_esc);
      int n = snprintf(resp, sizeof resp, "{\"ok\":false,\"error\":\"%s\"}\n", err_esc);
      if (n > 0) send_all(client_fd, resp, (size_t)n);
    }
    return;
  }

  if (strcmp(line, "EXIT") == 0) {
    const char *ok = "{\"ok\":true}\n";
    send_all(client_fd, ok, strlen(ok));
    if (callbacks && callbacks->on_exit) callbacks->on_exit(callbacks->ctx);
    return;
  }

  const char *err = "{\"ok\":false,\"error\":\"unknown command\"}\n";
  send_all(client_fd, err, strlen(err));
}

void pocket_ps3_devshell_poll(pocket_ps3_devshell *shell,
                              const pocket_ps3_devshell_state *state,
                              const pocket_ps3_devshell_callbacks *callbacks) {
  if (!shell || !shell->active || shell->listen_fd < 0) return;

  struct pollfd pfd;
  pfd.fd = shell->listen_fd;
  pfd.events = POLLIN;
  pfd.revents = 0;

  if (netPoll(&pfd, 1, 0) <= 0 || !(pfd.revents & POLLIN)) return;

  struct sockaddr_in peer;
  socklen_t peer_len = sizeof peer;
  int client_fd = netAccept(shell->listen_fd, (const struct sockaddr *)&peer, &peer_len);
  if (client_fd < 0) return;

  handle_client(shell, client_fd, state, callbacks);
  netClose(client_fd);
}

bool pocket_ps3_devshell_consume_input(pocket_ps3_devshell *shell,
                                       pocket_input_frame *frame) {
  if (!shell || !frame || shell->inject_remaining == 0) return false;
  frame->buttons |= shell->inject_buttons;
  frame->axes = shell->inject_axes;
  frame->axis_count = 4;
  shell->inject_remaining--;
  return true;
}

void pocket_ps3_devshell_shutdown(pocket_ps3_devshell *shell) {
  if (!shell) return;
  if (shell->listen_fd >= 0) {
    netClose(shell->listen_fd);
    shell->listen_fd = -1;
  }
  shell->active = false;
  if (shell->net_ready) {
    netDeinitialize();
    shell->net_ready = false;
  }
}
