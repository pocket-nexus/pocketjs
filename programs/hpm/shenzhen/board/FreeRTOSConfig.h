/* SPDX-License-Identifier: BSD-3-Clause
 * HPM6880 machine timer and interrupt settings from HPM SDK's VG-Lite example.
 * Copyright (c) 2021-2024 HPMicro */
#ifndef FREERTOS_CONFIG_H
#define FREERTOS_CONFIG_H
#include "board.h"

#if portasmHAS_MTIME == 0
#define configMTIME_BASE_ADDRESS 0
#define configMTIMECMP_BASE_ADDRESS 0
#else
#define configMTIME_BASE_ADDRESS HPM_MCHTMR_BASE
#define configMTIMECMP_BASE_ADDRESS (HPM_MCHTMR_BASE + 8UL)
#endif

#define configUSE_PREEMPTION 1
#define configCPU_CLOCK_HZ 24000000UL
#define configTICK_RATE_HZ 1000
#define configMAX_PRIORITIES 7
#define configMINIMAL_STACK_SIZE 512
#define configMAX_TASK_NAME_LEN 16
#define configUSE_16_BIT_TICKS 0
#define configIDLE_SHOULD_YIELD 0
#define configUSE_IDLE_HOOK 0
#define configUSE_TICK_HOOK 0
#define configUSE_CO_ROUTINES 0
#define configUSE_TIMERS 1
#define configTIMER_TASK_PRIORITY 6
#define configTIMER_QUEUE_LENGTH 4
#define configTIMER_TASK_STACK_DEPTH 512
#define configTOTAL_HEAP_SIZE (512 * 1024)
#define configCHECK_FOR_STACK_OVERFLOW 2
#define configUSE_MALLOC_FAILED_HOOK 1
#define configHSP_ENABLE 0
#define INCLUDE_vTaskDelay 1
#define INCLUDE_vTaskSuspend 1
#define INCLUDE_xTaskGetSchedulerState 1
#define INCLUDE_uxTaskGetStackHighWaterMark 1
#ifndef __ASSEMBLER__
void cruise_fail(unsigned code) __attribute__((noreturn));
void vConfigureTickInterrupt(void);
void vClearTickInterrupt(void);
#endif
#define configASSERT(x) do { if (!(x)) cruise_fail(0xa0000000u | __LINE__); } while (0)
#define configSETUP_TICK_INTERRUPT() vConfigureTickInterrupt()
#define configCLEAR_TICK_INTERRUPT() vClearTickInterrupt()
#endif
