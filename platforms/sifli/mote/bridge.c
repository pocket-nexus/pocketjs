#include "pocket/mote.h"
#include "bf0_hal.h"

static uint32_t millis(void) {
  return (uint32_t)((uint64_t)rt_tick_get() * 1000 / RT_TICK_PER_SECOND);
}

static uint32_t cycles(void) { return HAL_DBG_DWT_GetCycles(); }

pocket_mote *pocket_mote_create(pocket_sifli_guest *guest) {
  return pocket_mote_attach(pocket_sifli_guest_context(guest), millis, cycles);
}
