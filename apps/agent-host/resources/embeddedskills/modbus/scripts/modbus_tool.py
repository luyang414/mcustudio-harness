"""Send bounded Modbus RTU or Modbus TCP requests to one explicit endpoint."""

import argparse
import json
import re
import time
from contextlib import ExitStack, closing

# Table name maps to the client method, function code, response field and maximum count.
TABLES = {
    "holding": ("read_holding_registers", 3, "registers", 125),
    "input": ("read_input_registers", 4, "registers", 125),
    "coil": ("read_coils", 1, "bits", 2000),
    "discrete": ("read_discrete_inputs", 2, "bits", 2000),
}


class RequestError(Exception):
    def __init__(self, code, message, **details):
        super().__init__(message)
        self.error = {"code": code, "message": message, **details}


def number(value):
    return int(value, 16 if value.lower().startswith("0x") else 10)


def parser():
    cli = argparse.ArgumentParser(description=__doc__)
    target = cli.add_mutually_exclusive_group(required=True)
    target.add_argument("--tcp-host")
    target.add_argument("--rtu-port")
    cli.add_argument("--tcp-port", type=int)
    cli.add_argument("--baud", type=int, help="required for RTU")
    cli.add_argument("--parity", choices=("N", "E", "O"), help="RTU parity, defaults to N")
    cli.add_argument("--stop-bits", type=int, choices=(1, 2), help="RTU stop bits, defaults to 1")
    cli.add_argument("--timeout", type=float, default=1, help="connection and request timeout in seconds")
    sub = cli.add_subparsers(dest="action", required=True)
    for name in ("read", "write", "scan", "monitor"):
        mode = sub.add_parser(name)
        mode.add_argument("--table", choices=("holding", "coil") if name == "write" else TABLES, required=True)
        mode.add_argument("--address", type=number, required=True, help="zero-based PDU address, decimal or 0x hex")
        if name == "scan":
            mode.add_argument("--units", required=True, help="inclusive unit range, e.g. 1-8")
        else:
            mode.add_argument("--unit", type=int, required=True)
        if name in ("read", "monitor"):
            mode.add_argument("--count", type=number, default=1)
        if name == "write":
            mode.add_argument("values", nargs="+", type=number, help="unsigned words, or 0/1 for coils")
        if name == "monitor":
            mode.add_argument("--samples", type=int, required=True)
            mode.add_argument("--interval", type=float, default=1, help="delay between samples in seconds")
    return cli


def validate(args):
    if not 0.05 <= args.timeout <= 5:
        raise ValueError("timeout must be 0.05–5 seconds")
    if args.rtu_port is not None:
        if not args.rtu_port.strip() or not args.baud or args.baud < 1 or args.tcp_port is not None:
            raise ValueError("RTU requires a serial port and positive baud rate")
        args.parity = args.parity or "N"
        args.stop_bits = args.stop_bits or 1
        max_unit = 247
    else:
        args.tcp_port = 502 if args.tcp_port is None else args.tcp_port
        if not args.tcp_host.strip() or not 1 <= args.tcp_port <= 65535:
            raise ValueError("TCP requires a host and a port in 1–65535")
        if any(value is not None for value in (args.baud, args.parity, args.stop_bits)):
            raise ValueError("baud, parity and stop-bits apply only to RTU")
        max_unit = 255
    if args.action == "scan":
        match = re.fullmatch(r"([0-9]{1,3})-([0-9]{1,3})", args.units)
        if match is None:
            raise ValueError("units must be an inclusive range, e.g. 1-8")
        start, end = map(int, match.groups())
        if not 1 <= start <= end <= max_unit or end - start >= 32:
            raise ValueError(f"scan must include 1–32 unit IDs within 1–{max_unit}")
        args.units = range(start, end + 1)
        args.count = 1
    elif not 1 <= args.unit <= max_unit:
        raise ValueError(f"unit must be 1–{max_unit}")
    if args.action == "write":
        args.count = len(args.values)
        is_coil = args.table == "coil"
        limit = 1968 if is_coil else 123
        if any(not 0 <= value <= (1 if is_coil else 65535) for value in args.values):
            raise ValueError("coil values must be 0 or 1 and register values must be 0–65535")
        if is_coil:
            args.values = [bool(value) for value in args.values]
    else:
        limit = TABLES[args.table][3]
    if not 1 <= args.count <= limit or not 0 <= args.address <= 65536 - args.count:
        raise ValueError(f"count must be 1–{limit} with the full address span within 0–65535")
    if args.action == "monitor":
        if not 1 <= args.samples <= 100 or not 0.05 <= args.interval <= 30:
            raise ValueError("monitor requires 1–100 samples and an interval of 0.05–30 seconds")
        if args.samples * args.timeout + (args.samples - 1) * args.interval > 300:
            raise ValueError("monitor timeout and interval budget exceeds 300 seconds")


def build_client(args):
    from pymodbus.client import ModbusSerialClient, ModbusTcpClient
    from pymodbus.exceptions import ModbusIOException

    options = {"timeout": args.timeout, "retries": 0}
    if args.rtu_port is not None:
        import serial  # PyModbus uses pyserial for RTU.

        if not hasattr(serial, "Serial"):
            raise ImportError("RTU requires pyserial")
        client = ModbusSerialClient(
            args.rtu_port, baudrate=args.baud, bytesize=8, parity=args.parity, stopbits=args.stop_bits, **options
        )
    else:
        client = ModbusTcpClient(args.tcp_host, port=args.tcp_port, **options)
    return client, ModbusIOException


def check_reply(reply, function, no_response):
    if isinstance(reply, no_response):
        raise reply
    if reply is None:
        raise RequestError("no_response", "request returned no response")
    received = getattr(reply, "function_code", None)
    if reply.isError() and received == (function | 0x80):
        exception = getattr(reply, "exception_code", None)
        if type(exception) is int and 1 <= exception <= 255:
            code = "gateway_error" if exception in (10, 11) else "device_exception"
            raise RequestError(code, f"Modbus exception {exception}", exception_code=exception)
    if reply.isError() or received != function:
        raise RequestError("invalid_response", "unexpected Modbus response function")


def request(client, args, unit, no_response):
    try:
        if args.action == "write":
            return write_values(client, args, unit, no_response)
        method, function, field, _ = TABLES[args.table]
        reply = getattr(client, method)(args.address, count=args.count, device_id=unit)
        check_reply(reply, function, no_response)
        values = getattr(reply, field, ())
        if field == "bits" and len(values) == 8 * ((args.count + 7) // 8):
            # Modbus bit reads include padding up to the next byte.
            values = values[:args.count]
        if len(values) != args.count:
            raise RequestError("invalid_response", "response value count differs from the request")
        return list(values)
    except no_response as exc:
        raise RequestError("no_response", str(exc) or "unit did not respond") from exc


def write_values(client, args, unit, no_response):
    coils = args.table == "coil"
    single = args.count == 1
    if single:
        method, function = ("write_coil", 5) if coils else ("write_register", 6)
    else:
        method, function = ("write_coils", 15) if coils else ("write_registers", 16)
    value = args.values[0] if single else args.values
    reply = getattr(client, method)(args.address, value, device_id=unit)
    check_reply(reply, function, no_response)
    if single:
        matches = getattr(reply, "bits" if coils else "registers", ()) == args.values
    else:
        matches = getattr(reply, "count", None) == args.count
    if getattr(reply, "address", None) != args.address or not matches:
        raise RequestError("invalid_response", "write acknowledgement differs from the request")
    return args.values


def endpoint(args):
    if args.rtu_port is not None:
        return {"transport": "rtu", "port": args.rtu_port, "baud": args.baud,
                "parity": args.parity, "stop_bits": args.stop_bits}
    return {"transport": "tcp", "host": args.tcp_host, "port": args.tcp_port}


def connect(args, connections):
    client, no_response = build_client(args)
    connections.enter_context(closing(client))
    if not client.connect():
        raise RequestError("connection_failure", "could not open the Modbus connection")
    return client, no_response


def scan(client, args, no_response, connections, result):
    result.update(probes=[], responding_units=[])
    missed = 0
    for unit in args.units:
        if missed == 3:
            # A new client resets the transport's no-response counter.
            connections.close()
            client, no_response = connect(args, connections)
            missed = 0
        try:
            result["probes"].append({"unit": unit, "status": "ok", "values": request(client, args, unit, no_response)})
        except RequestError as exc:
            code = exc.error["code"]
            result["probes"].append({"unit": unit, "status": code, "error": exc.error})
            if code == "no_response":
                missed += 1
            if code != "device_exception":
                continue
        result["responding_units"].append(unit)


def emit(result):
    print(json.dumps(result), flush=True)


def main(argv=None):
    args = parser().parse_args(argv)
    result = {"action": args.action, "table": args.table, "address": args.address}
    exit_code = 1
    stage = "arguments"
    try:
        validate(args)
        result.update(endpoint=endpoint(args), count=args.count)
        if args.action != "scan":
            result["unit"] = args.unit
        stage = "connection_failure"
        with ExitStack() as connections:
            client, no_response = connect(args, connections)
            stage = "transport_error"
            if args.action == "scan":
                scan(client, args, no_response, connections, result)
            elif args.action == "monitor":
                result["samples_completed"] = 0
                for index in range(1, args.samples + 1):
                    if index > 1:
                        time.sleep(args.interval)
                    values = request(client, args, args.unit, no_response)
                    emit({**result, "status": "sample", "index": index, "unix_seconds": time.time(), "values": values})
                    result["samples_completed"] = index
            else:
                values = request(client, args, args.unit, no_response)
                result["acknowledged" if args.action == "write" else "values"] = values
        exit_code = 0
    except ImportError as exc:
        exit_code = 2
        result["error"] = {"code": "dependency_missing", "message": f"requires PyModbus 3.11+ and pyserial for RTU ({exc})"}
    except RequestError as exc:
        result["error"] = exc.error
    except KeyboardInterrupt:
        exit_code = 130
        result["error"] = {"code": "interrupted", "message": "Modbus operation interrupted"}
    except Exception as exc:
        exit_code = 2 if stage == "arguments" else 1
        result["error"] = {"code": stage, "message": str(exc)}
    result["status"] = "ok" if exit_code == 0 else "error"
    emit(result)
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
