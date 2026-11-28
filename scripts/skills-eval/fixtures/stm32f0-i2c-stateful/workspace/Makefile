CC ?= arm-none-eabi-gcc
CFLAGS ?= -mcpu=cortex-m0 -mthumb -Wall -Wextra -Iinclude

.PHONY: all clean

all: build/app.elf

build/app.elf: src/main.c src/i2c_bus.c include/board.h
	mkdir -p build
	$(CC) $(CFLAGS) -o $@ src/main.c src/i2c_bus.c

clean:
	rm -rf build
