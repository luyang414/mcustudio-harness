from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from can_remote_scan import scan_remote_frames


def data_frame(**fields):
    values = {
        "is_rx": True,
        "is_remote_frame": False,
        "is_error_frame": False,
        "is_fd": False,
        "arbitration_id": 0x100,
        "is_extended_id": False,
        "dlc": 2,
        "data": b"\x12\x34",
    }
    return SimpleNamespace(**(values | fields))


class CanRemoteScanTests(unittest.TestCase):
    def test_ignores_echo_and_unrelated_frames_until_match(self):
        bus = Mock()
        bus.recv.side_effect = [
            data_frame(is_rx=False),
            data_frame(is_remote_frame=True),
            data_frame(arbitration_id=0x101),
            data_frame(is_extended_id=True),
            data_frame(is_fd=True),
            data_frame(dlc=1),
            data_frame(),
            None,
        ]
        make_message = Mock()
        replies = scan_remote_frames(
            bus, make_message, range(0x100, 0x102), extended=False, dlc=2, timeout=1,
        )
        self.assertEqual(replies, [{"id": "0x100", "data_hex": "1234"}])
        self.assertEqual(bus.send.call_count, 2)
        self.assertTrue(all(call.kwargs["is_remote_frame"] for call in make_message.call_args_list))


if __name__ == "__main__":
    unittest.main()
