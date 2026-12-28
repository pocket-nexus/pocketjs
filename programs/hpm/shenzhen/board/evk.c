/* HPM6800EVK, parallel RGB, BOE TV070WS5. No external vehicle interface. */
#include <math.h>
#include <string.h>
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"
#include "hpm_gpio_drv.h"
#include "hpm_lcdc_drv.h"
#include "hpm_mchtmr_drv.h"
#include "hpm_pixelmux_drv.h"
#include "board.h"
#include "drive.h"

#define LCD BOARD_LCD_BASE

/* Noncached diagnostics let OpenOCD sample a running board without halting
   the CPU. The snapshot is a separate surface so a slow USB read cannot tear. */
struct Report {
    uint32_t magic, stage, error, frames, flips, time_ms, fps100, draw_us, max_us;
    uint32_t gpu_id, cpu_hz, gpu_hz, lcd_hz, front, capture, request, captured;
    DrawStats gpu;
    Trip trip;
    uint32_t underflows, missed, buttons, heap_min, stack_min, pc;
    uint32_t timings[12];
};
_Static_assert(offsetof(struct Report, request) == 0x3c &&
                   offsetof(struct Report, buttons) == 0x7c && offsetof(struct Report, pc) == 0x88,
               "Keep the JTAG monitor layout in sync with tools/device.py");
volatile struct Report cruise_report
    __attribute__((aligned(64), section(".noncacheable.non_init")));
#define report cruise_report
#ifdef CRUISE_PROFILE
uint32_t timing[12];
#endif
static SemaphoreHandle_t vsync;
static volatile bool pending;
static Surface frames[3], capture;

void cruise_fail(unsigned code) {
    report.error = code;
    __asm volatile("fence rw,rw" ::: "memory");
    for (;;)
        __asm volatile("wfi");
}
long exception_handler(long cause, long pc) {
    report.pc = pc;
    cruise_fail(0xe0000000u | cause);
}
void vApplicationStackOverflowHook(TaskHandle_t task, char *name) {
    (void)task;
    (void)name;
    cruise_fail(0xf001);
}
void vApplicationMallocFailedHook(void) {
    cruise_fail(0xf002);
}

uint32_t microseconds(void) {
    return (uint32_t)(mchtmr_get_count(HPM_MCHTMR) / 24u);
}

SDK_DECLARE_EXT_ISR_M(BOARD_LCD_IRQ, scanout_interrupt)
void scanout_interrupt(void) {
    uint32_t status = lcdc_get_status(LCD);
    if (status & (LCDC_ST_URGENT_UNDERRUN_MASK | LCDC_ST_UNDERRUN_MASK))
        ++report.underflows;
    uint32_t dma = lcdc_get_dma_status(LCD);
    if (dma)
        lcdc_clear_dma_status(LCD, dma);
    uint32_t shadow = LCD->SHADOW_DONE_ST;
    if (shadow)
        LCD->SHADOW_DONE_ST = shadow;
    lcdc_clear_status(LCD, status & ~LCDC_ST_SHADOW_DONE_MASK);
    if (pending && ((shadow & 1u) || lcdc_layer_control_shadow_loaded(LCD, 0))) {
        pending = false;
        ++report.flips;
        BaseType_t wake = pdFALSE;
        xSemaphoreGiveFromISR(vsync, &wake);
        portYIELD_FROM_ISR(wake);
    }
}

static void panel_init(void) {
    vsync = xSemaphoreCreateBinary();
    configASSERT(vsync);
    intc_m_disable_irq(BOARD_LCD_IRQ);
    init_lcd_rgb_ctl_pins();
    init_lcd_rgb_pins();
    gpio_set_pin_output(HPM_GPIO0, GPIO_DO_GPIOY, 5);
    gpio_write_pin(HPM_GPIO0, GPIO_DO_GPIOY, 5, 1);
    gpio_set_pin_output(HPM_GPIO0, GPIO_DO_GPIOA, 9);
    gpio_write_pin(HPM_GPIO0, GPIO_DO_GPIOA, 9, 0);
    gpio_set_pin_output(HPM_GPIO0, GPIO_DO_GPIOA, 14);
    gpio_write_pin(HPM_GPIO0, GPIO_DO_GPIOA, 14, 0);
    vTaskDelay(pdMS_TO_TICKS(10));
    gpio_write_pin(HPM_GPIO0, GPIO_DO_GPIOA, 14, 1);
    vTaskDelay(pdMS_TO_TICKS(10));
    pixelmux_rgb_data_source_enable(pixelmux_rgb_sel_lcdc0);
    clock_add_to_group(clock_lcd0, 0);
    uint32_t div = (clock_get_frequency(clk_pll4clk0) + 25600000) / 51200000;
    clock_set_source_divider(clock_lcd0, clk_src_pll4_clk0, div ? div : 1);
    report.lcd_hz = clock_get_frequency(clock_lcd0);
    if ((LCD->CTRL & LCDC_CTRL_DISP_ON_MASK) && !LCD->DISP_WN_SIZE) {
        lcdc_software_reset(LCD);
        LCD->CTRL &= ~LCDC_CTRL_DISP_ON_MASK;
    } else {
        lcdc_turn_off_display(LCD);
    }
    lcdc_config_t cfg = {0};
    lcdc_get_default_config(LCD, &cfg);
    cfg.resolution_x = WIDTH;
    cfg.resolution_y = HEIGHT;
    cfg.hsync.pulse_width = 20;
    cfg.hsync.back_porch_pulse = 140;
    cfg.hsync.front_porch_pulse = 160;
    cfg.vsync.pulse_width = 3;
    cfg.vsync.back_porch_pulse = 20;
    cfg.vsync.front_porch_pulse = 12;
    cfg.control.invert_hsync = true;
    cfg.control.invert_vsync = true;
    cfg.control.invert_href = false;
    cfg.control.invert_pixel_data = false;
    cfg.control.invert_pixel_clock = false;
    cfg.background.u = 0xff000000;
    lcdc_init(LCD, &cfg);
    lcdc_layer_config_t layer = {0};
    lcdc_get_default_layer_config(LCD, &layer, display_pixel_format_rgb565, 0);
    layer.width = WIDTH;
    layer.height = HEIGHT;
    layer.buffer = (uintptr_t)frames[0].data;
    layer.max_bytes = lcdc_layer_max_bytes_1024;
    lcdc_config_layer(LCD, 0, &layer, true);
    LCD->SHADOW_DONE_ST = LCDC_SHADOW_DONE_ST_VAL_MASK;
    LCD->SHADOW_DONE_INT_EN = LCDC_SHADOW_DONE_INT_EN_VAL_SET(1);
    lcdc_clear_status(LCD, LCDC_ST_VSYNC_MASK | LCDC_ST_VS_BLANK_MASK);
    lcdc_enable_interrupt(LCD, LCDC_INT_EN_SHADOW_DONE_MASK | LCDC_INT_EN_VSYNC_MASK);
    lcdc_turn_on_display(LCD);
    intc_m_enable_irq_with_priority(BOARD_LCD_IRQ, 1);
    gpio_write_pin(HPM_GPIO0, GPIO_DO_GPIOA, 9, 1);
}

static void present(Surface s) {
    /* Three targets let the next draw overlap the last pending shadow load. */
    if (pending && xSemaphoreTake(vsync, pdMS_TO_TICKS(120)) != pdTRUE) {
        ++report.missed;
        if (!lcdc_layer_control_shadow_loaded(LCD, 0))
            cruise_fail(0xc101);
    }
    (void)xSemaphoreTake(vsync, 0);
    taskENTER_CRITICAL();
    LCD->SHADOW_DONE_ST = 1;
    __asm volatile("fence w,o" ::: "memory");
    lcdc_layer_set_next_buffer(LCD, 0, (uintptr_t)s.data);
    pending = true;
    taskEXIT_CRITICAL();
    report.front = (uintptr_t)s.data;
}

static unsigned buttons(uint32_t now) {
    unsigned value = (!gpio_read_pin(HPM_GPIO0, BOARD_KEY1_GPIO_INDEX, BOARD_KEY1_GPIO_PIN)) |
                     ((!gpio_read_pin(HPM_GPIO0, BOARD_KEY2_GPIO_INDEX, BOARD_KEY2_GPIO_PIN)) << 1);
    unsigned edge = read_keys(value, now);
    if (report.buttons) {
        edge |= report.buttons;
        report.buttons = 0;
    }
    return edge;
}

static void run(void *arg) {
    (void)arg;
    report.stage = 2;
    board_init_gpio_pins();
    paint_init();
    report.gpu_id = *(volatile uint32_t *)(HPM_GPU_BASE + 0x20);
    report.gpu_hz = clock_get_frequency(clock_gpu0);
    report.cpu_hz = clock_get_frequency(clock_cpu0);
    report.stage = 3;
    for (int i = 0; i < 3; i++)
        frames[i] = surface(WIDTH, HEIGHT, RGB565);
    capture = surface(WIDTH, HEIGHT, RGB565);
    report.capture = (uintptr_t)capture.data;
    cruise_init();
    report.stage = 4;
    cruise_frame(frames[0], 0, 0);
    finish();
    report.stage = 5;
    panel_init();
    report.front = (uintptr_t)frames[0].data;
    report.stage = 6;
    unsigned index = 1, window = 0, worst = 0;
    uint32_t last = microseconds(), start = last;
    for (;;) {
        uint32_t t = microseconds();
        float dt = fminf((t - last) * .000001f, .12f);
        last = t;
        draws = (DrawStats){0};
        Surface frame = frames[index];
        cruise_frame(frame, dt, buttons(t));
        finish();
        uint32_t elapsed = microseconds() - t;
        if (elapsed > worst)
            worst = elapsed;
#ifdef CRUISE_PROFILE
        for (int k = 0; k < 12; k++) {
            unsigned since_start = timing[k] - t;
            report.timings[k] = since_start <= elapsed ? since_start : 0;
        }
#endif
        report.draw_us = elapsed;
        report.gpu = draws;
        report.trip = trip;
        if (report.request != report.captured) {
            uint32_t token = report.request;
            copy_async(capture, 0, 0, frame, bounds(frame));
            copy_wait();
            __asm volatile("fence rw,rw" ::: "memory");
            report.captured = token;
        }
        present(frame);
        index = (index + 1) % 3;
        ++report.frames;
        ++window;
        report.time_ms = (uint32_t)(mchtmr_get_count(HPM_MCHTMR) / 24000);
        if (t - start >= 1000000) {
            report.fps100 = window * 100000000ULL / (t - start);
            report.max_us = worst;
            report.heap_min = xPortGetMinimumEverFreeHeapSize();
            report.stack_min = uxTaskGetStackHighWaterMark(NULL);
            start = t;
            window = 0;
            worst = 0;
        }
    }
}

int main(void) {
    board_init();
    report = (struct Report){.magic = 0x535a4556, .stage = 1};
    configASSERT(xTaskCreate(run, "cruise", 16384, NULL, 4, NULL) == pdPASS);
    vTaskStartScheduler();
    cruise_fail(0xf003);
}
