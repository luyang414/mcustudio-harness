import contextlib
import io
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import modbus_tool


class NoResponse(Exception):
    pass


def response(function, **fields):
    return SimpleNamespace(function_code=function, isError=lambda: function >= 128, **fields)


class ModbusTests(unittest.TestCase):
    def invoke(self, arguments, client):
        output = io.StringIO()
        with patch.object(modbus_tool, "build_client", return_value=(client, NoResponse)) as build:
            with contextlib.redirect_stdout(output):
                code = modbus_tool.main(arguments)
        return code, [json.loads(line) for line in output.getvalue().splitlines()], build

    def test_tcp_read_uses_selected_table_and_trims_bit_padding(self):
        client = Mock()
        client.read_discrete_inputs.return_value = response(2, bits=[True, False] + [False] * 6)
        code, result, _ = self.invoke(
            ["--tcp-host", "bench", "read", "--unit", "255", "--table", "discrete", "--address", "0x20", "--count", "2"],
            client,
        )
        self.assertEqual(code, 0)
        self.assertEqual(result[0]["values"], [True, False])
        client.read_discrete_inputs.assert_called_once_with(32, count=2, device_id=255)
        client.close.assert_called_once()

    def test_scan_distinguishes_device_exception_gateway_error_and_silence(self):
        client = Mock()
        client.read_holding_registers.side_effect = [
            NoResponse(), response(131, exception_code=2), response(131, exception_code=11), response(3, registers=[14]),
        ]
        code, result, _ = self.invoke(
            ["--rtu-port", "mock", "--baud", "9600", "scan", "--units", "1-4", "--table", "holding", "--address", "0"],
            client,
        )
        self.assertEqual(code, 0)
        self.assertEqual(result[0]["responding_units"], [2, 4])
        self.assertEqual(
            [probe["status"] for probe in result[0]["probes"]],
            ["no_response", "device_exception", "gateway_error", "ok"],
        )
        self.assertEqual(client.read_holding_registers.call_count, 4)
        client.connect.assert_called_once()
        client.close.assert_called_once()

    def test_scan_reopens_after_three_unanswered_probes_and_continues(self):
        first, second = Mock(), Mock()
        first.read_holding_registers.side_effect = [NoResponse(), NoResponse(), NoResponse()]
        second.read_holding_registers.return_value = response(3, registers=[7])
        output = io.StringIO()
        with patch.object(modbus_tool, "build_client", side_effect=[(first, NoResponse), (second, NoResponse)]):
            with contextlib.redirect_stdout(output):
                code = modbus_tool.main([
                    "--tcp-host", "bench", "scan", "--units", "1-5", "--table", "holding", "--address", "0",
                ])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(output.getvalue())["responding_units"], [4, 5])
        self.assertEqual(first.read_holding_registers.call_count, 3)
        self.assertEqual(second.read_holding_registers.call_count, 2)
        for client in (first, second):
            client.connect.assert_called_once()
            client.close.assert_called_once()

    def test_monitor_emits_samples_and_reports_failure(self):
        client = Mock()
        client.read_input_registers.side_effect = [response(4, registers=[12]), NoResponse()]
        with patch.object(modbus_tool.time, "sleep"):
            code, result, _ = self.invoke(
                ["--tcp-host", "bench", "monitor", "--unit", "1", "--table", "input", "--address", "1", "--samples", "3"],
                client,
            )
        self.assertEqual(code, 1)
        self.assertEqual([entry["status"] for entry in result], ["sample", "error"])
        self.assertEqual(result[-1]["samples_completed"], 1)
        self.assertEqual(client.read_input_registers.call_count, 2)

    def test_write_requires_matching_acknowledgement(self):
        client = Mock()
        client.write_coils.return_value = response(15, address=9, count=1)
        code, result, _ = self.invoke(
            ["--tcp-host", "bench", "write", "--unit", "1", "--table", "coil", "--address", "9", "1", "0"],
            client,
        )
        self.assertEqual(code, 1)
        self.assertEqual(result[0]["error"]["code"], "invalid_response")
        client.write_coils.assert_called_once_with(9, [True, False], device_id=1)

    def test_rejects_out_of_range_span_before_connecting(self):
        client = Mock()
        code, _, build = self.invoke(
            ["--rtu-port", "mock", "--baud", "9600", "read", "--unit", "1", "--table", "holding", "--address", "65535", "--count", "2"],
            client,
        )
        self.assertEqual(code, 2)
        build.assert_not_called()


if __name__ == "__main__":
    unittest.main()
