/* Priority of the SDK's driver threads. */
#pragma once
#include <rtthread.h>

/* Put an SDK driver thread above the calling thread, which runs the runtime.
 * The LCD thread starts every transfer and reports its end, and the touch
 * thread sleeps several times in one report: below the runtime's thread, each
 * step waits until that thread sleeps. */
static inline void pocket_sifli_raise_thread(const char *name) {
  rt_thread_t thread = rt_thread_find((char *)name);
  rt_uint8_t priority = rt_thread_self()->current_priority;
  if (thread != RT_NULL && priority > 0U && thread->current_priority >= priority) {
    --priority;
    (void)rt_thread_control(thread, RT_THREAD_CTRL_CHANGE_PRIORITY, &priority);
  }
}
