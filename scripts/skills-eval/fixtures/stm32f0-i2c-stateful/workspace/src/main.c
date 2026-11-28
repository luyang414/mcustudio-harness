#include "board.h"

int main(void) {
    board_clock_init();
    i2c_bus_init();

    uint8_t value = 0;
    if (i2c_read_register(0x00, &value) != 0) {
        return 1;
    }
    return 0;
}
