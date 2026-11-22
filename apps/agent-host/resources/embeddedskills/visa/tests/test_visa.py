import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, call, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import visa_tool


class VisaTests(unittest.TestCase):
    def invoke(self, arguments, instrument, manager=None):
        if manager is None:
            manager = Mock()
        manager.open_resource.return_value = instrument
        output = io.StringIO()
        with patch.object(visa_tool, "open_manager", return_value=manager) as connect:
            with contextlib.redirect_stdout(output):
                code = visa_tool.main(["--resource", "TCPIP0::bench::INSTR", *arguments])
        return code, json.loads(output.getvalue()), manager, connect

    def test_query_targets_selected_resource_and_closes_sessions(self):
        instrument = Mock()
        instrument.query.return_value = "MCU,MOCK"
        code, result, manager, _ = self.invoke(["--timeout-ms", "600", "query", "*IDN?"], instrument)
        self.assertEqual(code, 0)
        self.assertEqual(result["response"], "MCU,MOCK")
        manager.open_resource.assert_called_once_with("TCPIP0::bench::INSTR", open_timeout=600)
        self.assertEqual(instrument.timeout, 600)
        instrument.close.assert_called_once()
        manager.close.assert_called_once()

    def test_ascii_waveform_exports_samples_in_order(self):
        instrument = Mock()
        instrument.query.return_value = "-0.5,1.25,3e-3\n"
        with tempfile.TemporaryDirectory() as root:
            output = Path(root) / "wave.csv"
            code, result, _, _ = self.invoke(["capture", ":CURV?", str(output), "--setup", ":DAT:ENC ASCII"], instrument)
            self.assertEqual(output.read_text().splitlines(), ["sample_index,value", "0,-0.5", "1,1.25", "2,0.003"])
        self.assertEqual(code, 0)
        self.assertEqual(result["samples"], 3)
        self.assertEqual(instrument.method_calls[:2], [call.write(":DAT:ENC ASCII"), call.query(":CURV?")])

    def test_screenshot_checks_block_length_and_leaves_no_file_on_failure(self):
        instrument = Mock()
        instrument.read_bytes.side_effect = [b"#2", b"12", b"\x89PNG\r\n\x1a\n"]
        with tempfile.TemporaryDirectory() as root:
            output = Path(root) / "capture.png"
            code, result, _, _ = self.invoke(["screenshot", ":DISP:DATA?", str(output)], instrument)
            self.assertFalse(output.exists())
        self.assertEqual(code, 1)
        self.assertEqual(result["status"], "error")
        instrument.close.assert_called_once()

    def test_screenshot_preserves_packed_bytes_and_disables_text_termination(self):
        instrument = Mock()
        image = b"\xff\xd8\xff\n\x01\x02\x03\x04\xff\xd9"
        instrument.read_bytes.side_effect = [b"#2", b"10", image]
        with tempfile.TemporaryDirectory() as root:
            output = Path(root) / "capture.jpg"
            code, result, _, _ = self.invoke(["--read-term", "lf", "screenshot", ":DISP:DATA?", str(output)], instrument)
            self.assertEqual(code, 0, result)
            self.assertEqual(output.read_bytes(), image)
        self.assertIsNone(instrument.read_termination)
        self.assertEqual(result["bytes"], len(image))

    def test_binary_waveform_respects_explicit_sample_type(self):
        instrument = Mock()
        instrument.read_bytes.side_effect = [b"#1", b"4", b"\xfe\xff\x34\x12"]
        with tempfile.TemporaryDirectory() as root:
            output = Path(root) / "wave.csv"
            code, result, _, _ = self.invoke(["capture", ":CURV?", str(output), "--format", "i16le"], instrument)
            self.assertEqual(code, 0, result)
            self.assertEqual(output.read_text().splitlines(), ["sample_index,value", "0,-2", "1,4660"])

    def test_existing_output_is_rejected_before_writing_to_instrument(self):
        with tempfile.TemporaryDirectory() as root:
            output = Path(root) / "wave.csv"
            output.write_bytes(b"keep")
            code, _, _, connect = self.invoke(["capture", ":CURV?", str(output)], Mock())
            self.assertEqual(output.read_bytes(), b"keep")
        self.assertEqual(code, 2)
        connect.assert_not_called()


if __name__ == "__main__":
    unittest.main()
