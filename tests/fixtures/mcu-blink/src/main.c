/* MCU Blink v1 — 第二轮任务应修改这一行版本注释 */
#include <stdint.h>

static void delay(uint32_t ms) {
    for (volatile uint32_t i = 0; i < ms * 1000u; ++i) { }
}

/* 新延时 API：第一轮应把 main 里的旧调用改为这个函数的调用。 */
static void delay_ms(uint32_t ms) {
    for (volatile uint32_t i = 0; i < ms * 1000u; ++i) { }
}

int main(void) {
    for (;;) {
        delay(100);
    }
    return 0;
}
