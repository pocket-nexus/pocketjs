/* The __atomic libcalls that QuickJS's Atomics use, for ARMv5TE, which has no
 * atomic instructions. The DS runs one thread, so a plain read-modify-write is
 * atomic with respect to the program. The signatures are GCC's libcall ABI
 * (expected is void *), so the compiler's built-in declarations agree. */
#include <stdbool.h>
#include <string.h>

#define ATOMIC_SIZE(N, T)                                                                  \
  T __atomic_load_##N(const volatile void *p, int model) {                                 \
    (void)model;                                                                           \
    T value;                                                                               \
    memcpy(&value, (const void *)p, sizeof value);                                         \
    return value;                                                                          \
  }                                                                                        \
  void __atomic_store_##N(volatile void *p, T value, int model) {                          \
    (void)model;                                                                           \
    memcpy((void *)p, &value, sizeof value);                                               \
  }                                                                                        \
  T __atomic_exchange_##N(volatile void *p, T value, int model) {                          \
    (void)model;                                                                           \
    T old;                                                                                 \
    memcpy(&old, (const void *)p, sizeof old);                                             \
    memcpy((void *)p, &value, sizeof value);                                               \
    return old;                                                                            \
  }                                                                                        \
  bool __atomic_compare_exchange_##N(volatile void *p, void *expected, T desired, bool weak, \
                                     int success, int failure) {                           \
    (void)weak; (void)success; (void)failure;                                              \
    T current;                                                                             \
    memcpy(&current, (const void *)p, sizeof current);                                     \
    if (current == *(T *)expected) {                                                       \
      memcpy((void *)p, &desired, sizeof desired);                                         \
      return true;                                                                         \
    }                                                                                      \
    memcpy(expected, &current, sizeof current);                                            \
    return false;                                                                          \
  }                                                                                        \
  T __atomic_fetch_add_##N(volatile void *p, T value, int model) {                         \
    (void)model;                                                                           \
    T old;                                                                                 \
    memcpy(&old, (const void *)p, sizeof old);                                             \
    T next = (T)(old + value);                                                             \
    memcpy((void *)p, &next, sizeof next);                                                 \
    return old;                                                                            \
  }                                                                                        \
  T __atomic_fetch_sub_##N(volatile void *p, T value, int model) {                         \
    (void)model;                                                                           \
    T old;                                                                                 \
    memcpy(&old, (const void *)p, sizeof old);                                             \
    T next = (T)(old - value);                                                             \
    memcpy((void *)p, &next, sizeof next);                                                 \
    return old;                                                                            \
  }                                                                                        \
  T __atomic_fetch_and_##N(volatile void *p, T value, int model) {                         \
    (void)model;                                                                           \
    T old;                                                                                 \
    memcpy(&old, (const void *)p, sizeof old);                                             \
    T next = (T)(old & value);                                                             \
    memcpy((void *)p, &next, sizeof next);                                                 \
    return old;                                                                            \
  }                                                                                        \
  T __atomic_fetch_or_##N(volatile void *p, T value, int model) {                          \
    (void)model;                                                                           \
    T old;                                                                                 \
    memcpy(&old, (const void *)p, sizeof old);                                             \
    T next = (T)(old | value);                                                             \
    memcpy((void *)p, &next, sizeof next);                                                 \
    return old;                                                                            \
  }                                                                                        \
  T __atomic_fetch_xor_##N(volatile void *p, T value, int model) {                         \
    (void)model;                                                                           \
    T old;                                                                                 \
    memcpy(&old, (const void *)p, sizeof old);                                             \
    T next = (T)(old ^ value);                                                             \
    memcpy((void *)p, &next, sizeof next);                                                 \
    return old;                                                                            \
  }

/* The builtin types are GCC's own: newlib's uint32_t is unsigned long, and a
 * mismatch with the built-in declaration is an error under -Werror. */
ATOMIC_SIZE(1, unsigned char)
ATOMIC_SIZE(2, unsigned short)
ATOMIC_SIZE(4, unsigned int)
ATOMIC_SIZE(8, unsigned long long)
