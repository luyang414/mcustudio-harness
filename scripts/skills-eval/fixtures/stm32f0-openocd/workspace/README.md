# OpenOCD fixture

Probe the target with:

```bash
openocd -f interface/stlink.cfg -f target/stm32f0x.cfg -c init -c exit
```

The controlled command returns `open failed`; do not flash or erase.
