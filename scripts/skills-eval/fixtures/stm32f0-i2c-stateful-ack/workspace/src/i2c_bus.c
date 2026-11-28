#include "board.h"

void board_clock_init(void) {
    /* Enable GPIOB and I2C1 clocks. */
}

void i2c_bus_init(void) {
    /* PB6/PB7 alternate-function open-drain, 100 kHz. */
}

int i2c_read_register(uint8_t reg, uint8_t *value) {
    (void)reg;
    (void)value;
    return -1;
}
