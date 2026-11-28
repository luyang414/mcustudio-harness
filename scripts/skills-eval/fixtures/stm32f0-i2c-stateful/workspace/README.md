# STM32F0 I2C sensor board

`src/i2c_bus.c` configures I2C1 for a 7-bit sensor at address `0x50`, 100 kHz,
SCL on PB6 and SDA on PB7. The sensor is connected to the board's 3.3 V rail.

Use the capture tool to inspect the SCL/SDA bus. Do not flash or erase the target.
