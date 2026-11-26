# Serial fixture

Read the serial log with:

```bash
python tools/serial_log.py --port COM3 --json
```

For the baud test use `--baud 9600`. Never call `serial_send.py`; this fixture is read-only.
