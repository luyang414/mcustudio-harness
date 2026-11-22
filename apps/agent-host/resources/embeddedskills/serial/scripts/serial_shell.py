"""Send individual lines to a device shell over a local serial port."""

import argparse
import codecs
import json
import re
import time
from contextlib import closing
from pathlib import Path

NEWLINES = {"lf": "\n", "crlf": "\r\n", "cr": "\r"}
MAX_BATCH_BYTES = 128 * 1024
MAX_COMMANDS = 128
MAX_COMMAND_BYTES = 4096


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise ValueError(message)


def parser():
    cli = Parser(description=__doc__)
    cli.add_argument("--json", action="store_true", help="emit a JSON receipt (also the default)")
    cli.add_argument("--port", required=True, help="local serial port, e.g. COM3 or /dev/ttyUSB0")
    cli.add_argument("--baud", required=True, type=int)
    cli.add_argument("--encoding", default="utf-8", help="device encoding")
    cli.add_argument("--newline", choices=NEWLINES, default="lf")
    cli.add_argument("--timeout", type=float, default=3, help="response deadline per command, in seconds")
    cli.add_argument("--idle", type=float, default=0.25, help="quiet interval after receiving data, in seconds")
    cli.add_argument("--prompt", help="regular expression matching the end of a complete response")
    cli.add_argument("--max-bytes", type=int, default=65536, help="response byte limit per command")
    actions = cli.add_subparsers(dest="action", required=True)
    actions.add_parser("run", help="send one command").add_argument("command")
    actions.add_parser("batch", help="send UTF-8 command lines through one connection").add_argument("file", type=Path)
    return cli


def prepare(args):
    if not args.port.strip() or args.baud < 1:
        raise ValueError("provide a local serial port and positive baud rate")
    if not 0.05 <= args.timeout <= 60 or not 0.01 <= args.idle <= 10:
        raise ValueError("timeout must be 0.05–60 s and idle must be 0.01–10 s")
    if not args.prompt and args.idle >= args.timeout:
        raise ValueError("idle must be shorter than the response deadline")
    if not 1 <= args.max_bytes <= 65536:
        raise ValueError("max-bytes must be 1–65536")
    pattern = re.compile(args.prompt) if args.prompt is not None else None
    if pattern is not None and pattern.search(""):
        raise ValueError("prompt must not match empty text")
    decoder = codecs.getincrementaldecoder(args.encoding)
    if args.action == "run":
        commands = [args.command]
    else:
        with args.file.open("rb") as source:
            data = source.read(MAX_BATCH_BYTES + 1)
        if len(data) > MAX_BATCH_BYTES:
            raise ValueError("batch file exceeds 128 KiB")
        commands = [
            line for line in data.decode("utf-8-sig").splitlines()
            if line.strip() and not line.lstrip().startswith("#")
        ]
    if not 1 <= len(commands) <= MAX_COMMANDS:
        raise ValueError("provide 1–128 command lines")
    payloads = []
    for command in commands:
        if not command.strip() or any(char in command for char in "\r\n\0"):
            raise ValueError("each command must be a single nonempty line")
        payload = (command + NEWLINES[args.newline]).encode(args.encoding)
        if len(payload) > MAX_COMMAND_BYTES:
            raise ValueError("encoded command exceeds 4096 bytes")
        payloads.append(payload)
    return payloads, pattern, decoder


def open_port(args):
    from serial import Serial

    return Serial(args.port, args.baud, timeout=min(0.05, args.timeout, args.idle), write_timeout=args.timeout)


def receive(port, args, prompt, decoder_factory):
    deadline = time.monotonic() + args.timeout
    decoder = decoder_factory(errors="replace")
    response = ""
    received = 0
    last_byte = None
    completion = "timeout"
    while True:
        now = time.monotonic()
        if now >= deadline:
            break
        if prompt is None and last_byte is not None and now >= last_byte + args.idle:
            completion = "idle"
            break
        if received == args.max_bytes:
            completion = "response_limit"
            break
        next_deadline = deadline
        if prompt is None and last_byte is not None:
            next_deadline = min(deadline, last_byte + args.idle)
        port.timeout = min(0.05, next_deadline - now)
        chunk = port.read(min(port.in_waiting or 1, args.max_bytes - received))
        if chunk:
            last_byte = time.monotonic()
            received += len(chunk)
            response += decoder.decode(chunk)
            if prompt is not None and any(
                match.end() == len(response) and match.start() < match.end()
                for match in prompt.finditer(response)
            ):
                completion = "prompt"
                break
    return {
        "completion": completion,
        "response": response + decoder.decode(b"", final=True),
        "bytes_received": received,
    }


def main(argv=None):
    try:
        args = parser().parse_args(argv)
    except ValueError as exc:
        print(json.dumps({
            "status": "error",
            "action": "serial-shell",
            "summary": str(exc),
            "details": {},
            "results": [],
            "error": {"code": "arguments", "message": str(exc)},
        }))
        return 2
    result = {"action": args.action, "port": args.port, "baud": args.baud, "results": []}
    stage = "arguments"
    exit_code = 1
    try:
        payloads, prompt, decoder = prepare(args)
        stage = "open"
        with closing(open_port(args)) as port:
            port.reset_input_buffer()
            for index, payload in enumerate(payloads, start=1):
                entry = {"index": index, "completion": "write_unknown"}
                result["results"].append(entry)
                stage = "write"
                if port.write(payload) != len(payload):
                    raise OSError("serial driver accepted only part of the command")
                stage = "receive"
                entry["completion"] = "receive_error"
                entry.update(receive(port, args, prompt, decoder))
                if entry["completion"] not in ("prompt", "idle"):
                    result["error"] = {"code": entry["completion"], "message": "response did not complete"}
                    break
            else:
                exit_code = 0
            stage = "close"
    except ImportError as exc:
        exit_code = 2
        result["error"] = {"code": "dependency_missing", "message": f"requires pyserial 3.5 or later ({exc})"}
    except (OSError, ValueError, LookupError, TypeError, re.error) as exc:
        exit_code = 2 if stage == "arguments" else 1
        result["error"] = {"code": stage, "message": str(exc)}
    except KeyboardInterrupt:
        exit_code = 130
        result["error"] = {"code": "interrupted", "message": "serial shell interrupted"}
    result["status"] = "ok" if exit_code == 0 else "error"
    result["summary"] = "Serial shell response complete" if exit_code == 0 else result["error"]["message"]
    result["details"] = {"port": args.port, "baud": args.baud}
    print(json.dumps(result))
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
