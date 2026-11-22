import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import saleae_capture


class LogicAnalyzerTests(unittest.TestCase):
    def mock_api(self):
        capture = Mock()
        capture.export_raw_data_csv.side_effect = (
            lambda directory, **options: (Path(directory) / "digital.csv").write_text("Time [s],Channel 0\n")
        )
        capture.export_data_table.side_effect = (
            lambda filepath, analyzers: Path(filepath).write_text("time,type,data\n")
        )
        capture.save_capture.side_effect = lambda filepath: Path(filepath).write_bytes(b"sal")
        manager = Mock()
        manager.get_devices.return_value = [SimpleNamespace(device_id="a", device_type="MOCK", is_simulation=False)]
        manager.start_capture.return_value = capture
        api = SimpleNamespace(
            Manager=SimpleNamespace(connect=Mock(return_value=manager)),
            LogicDeviceConfiguration=Mock(),
            CaptureConfiguration=Mock(),
            TimedCaptureMode=Mock(),
            DataTableExportConfiguration=Mock(),
            RadixType=SimpleNamespace(HEXADECIMAL=object()),
        )
        return api, manager, capture

    def invoke(self, arguments, api):
        output = io.StringIO()
        with patch.object(saleae_capture, "load_api", return_value=api) as load:
            with contextlib.redirect_stdout(output):
                code = saleae_capture.main(arguments)
        return code, json.loads(output.getvalue()), load

    def capture_args(self, root):
        return [
            "capture", "--device", "a", "--channels", "0-6", "--sample-rate", "4000000",
            "--duration", "0.1", "--output-dir", str(Path(root) / "capture"),
        ]

    def test_one_capture_exports_raw_and_each_requested_decoder(self):
        api, manager, capture = self.mock_api()
        with tempfile.TemporaryDirectory() as root:
            code, result, _ = self.invoke(self.capture_args(root) + [
                "--decode", "i2c:scl=0,sda=1", "--decode", "spi:clk=2,mosi=3,cs=4,mode=3",
                "--decode", "uart:rx=5,baud=57600", "--decode", "can:rx=6,baud=500000",
            ], api)
            self.assertEqual(code, 0, result)
            self.assertTrue(all(Path(path).is_file() for path in result["files"].values()))
        self.assertEqual([call.args[0] for call in capture.add_analyzer.call_args_list], ["I2C", "SPI", "Async Serial", "CAN"])
        self.assertEqual(capture.add_analyzer.call_args_list[0].kwargs["settings"], {"SCL": 0, "SDA": 1})
        spi = capture.add_analyzer.call_args_list[1].kwargs["settings"]
        self.assertEqual(spi["Clock State"], "Clock is High when inactive (CPOL = 1)")
        self.assertEqual(spi["Clock Phase"], "Data is Valid on Clock Trailing Edge (CPHA = 1)")
        self.assertEqual(capture.add_analyzer.call_args_list[2].kwargs["settings"], {
            "Input Channel": 5, "Bit Rate (Bits/s)": 57600,
        })
        self.assertEqual(capture.add_analyzer.call_args_list[3].kwargs["settings"], {
            "CAN": 6, "Bit Rate (Bits/s)": 500000,
        })
        manager.start_capture.assert_called_once()
        capture.wait.assert_called_once()
        capture.close.assert_called_once()
        manager.close.assert_called_once()

    def test_unsupported_decoder_returns_partial_with_raw_capture(self):
        api, _, capture = self.mock_api()
        capture.add_analyzer.side_effect = RuntimeError("analyzer unavailable")
        with tempfile.TemporaryDirectory() as root:
            code, result, _ = self.invoke(self.capture_args(root) + ["--decode", "can:rx=6"], api)
            self.assertEqual(code, 1)
            self.assertEqual(result["status"], "partial")
            self.assertTrue(Path(result["files"]["raw"]).is_file())
            self.assertEqual(result["decoder_errors"][0]["analyzer"], "can")
        capture.close.assert_called_once()

    def test_rejects_decoder_using_unrecorded_channel_before_connect(self):
        api, _, _ = self.mock_api()
        with tempfile.TemporaryDirectory() as root:
            code, _, load = self.invoke(self.capture_args(root) + ["--decode", "i2c:scl=0,sda=8"], api)
        self.assertEqual(code, 2)
        load.assert_not_called()


if __name__ == "__main__":
    unittest.main()
