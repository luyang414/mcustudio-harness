#ifndef BOARD_H
#define BOARD_H

#include <stdint.h>

#define I2C_SENSOR_ADDRESS 0x50u
#define I2C_SCL_PIN 6u
#define I2C_SDA_PIN 7u

void board_clock_init(void);
void i2c_bus_init(void);
int i2c_read_register(uint8_t reg, uint8_t *value);

#endif
