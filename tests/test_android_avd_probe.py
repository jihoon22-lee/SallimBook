"""Probe orchestration tests; these do not count as Android device tests."""

import json
import subprocess
import sys
import tempfile
import time
import unittest
import zipfile
from pathlib import Path

from scripts.inspect_android_cloud_apks import inspect_release

ROOT = Path(__file__).resolve().parents[1]


class AvdProbeTests(unittest.TestCase):
    def exercise(self, *, boot=True, create=True, command=None, command_timeout=10, interrupt=None):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sdk = root / "sdk"
            programs = {
                "emulator/emulator": (
                    "import sys, time\n"
                    "if '-accel-check' in sys.argv: print('KVM unavailable'); sys.exit(1)\n"
                    "if '-version' in sys.argv: print('synthetic emulator'); sys.exit(0)\n"
                    "assert sys.argv[sys.argv.index('-gpu') + 1] == 'lavapipe'\n"
                    "from pathlib import Path\n"
                    "import os\n"
                    "sentinel = Path(os.environ['ANDROID_AVD_HOME']) / 'synthetic-exit'\n"
                    "limit = time.monotonic() + 30\n"
                    "while not sentinel.exists() and time.monotonic() < limit: time.sleep(0.01)\n"
                    "exit_code = int(sentinel.read_text())\n"
                    "sentinel.unlink()\n"
                    "os._exit(exit_code)\n"
                ),
                "cmdline-tools/test/bin/avdmanager": f"raise SystemExit({0 if create else 1})\n",
                "platform-tools/adb": (
                    "import sys\n"
                    f"if 'sys.boot_completed' in sys.argv: print({'1' if boot else '0'!r})\n"
                ),
            }
            for name, source in programs.items():
                path = sdk / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(f"#!{sys.executable}\n" + source)
                path.chmod(0o755)
            output = root / "result"
            argv = [
                sys.executable,
                str(ROOT / "scripts/probe_android_avd.py"),
                "--sdk-root",
                str(sdk),
                "--image",
                "synthetic",
                "--output",
                str(output),
                "--software",
                "--boot-timeout",
                "1",
                "--port",
                "5680",
                "--adb-port",
                "15049",
                "--command-timeout",
                str(command_timeout),
            ]
            if command:
                argv += ["--command", *command]
            process = subprocess.Popen(
                argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
            )
            try:
                if interrupt:
                    deadline = time.monotonic() + 5
                    while not interrupt.exists() and time.monotonic() < deadline:
                        time.sleep(0.02)
                    self.assertTrue(interrupt.exists(), "Synthetic command did not start")
                    process.terminate()
                process.communicate(timeout=15)
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait(timeout=5)
            result = json.loads((output / "result.json").read_text())
            self.assertTrue(result["emulator_stopped"])
            if create:
                self.assertEqual(result["adb_stop_exit_code"], 0)
            return process.returncode, result

    def test_success_is_only_boot_evidence(self):
        code, result = self.exercise()
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "PASS")
        self.assertEqual(result["command_status"], "NOT_RUN")
        self.assertEqual(result["acceleration"]["exit_code"], 1)
        self.assertTrue(result["emulator_alive_at_cleanup"])
        self.assertNotIn("emulator_exit_code", result)

    def test_emulator_lost_after_boot_cannot_be_a_successful_command(self):
        for exit_code in (0, 139):
            with self.subTest(exit_code=exit_code):
                command = [
                    sys.executable,
                    "-c",
                    (
                        "import os, time\n"
                        "from pathlib import Path\n"
                        "root = Path(os.environ['ANDROID_AVD_HOME'])\n"
                        f"(root / 'tmp').write_text({str(exit_code)!r})\n"
                        "sentinel = root / 'synthetic-exit'\n"
                        "(root / 'tmp').rename(sentinel)\n"
                        "while sentinel.exists(): time.sleep(0.01)\n"
                        "time.sleep(0.2)\n"
                    ),
                ]
                code, result = self.exercise(command=command)
                self.assertEqual(code, 2)
                self.assertTrue(result["boot_completed"])
                self.assertFalse(result["emulator_alive_at_cleanup"])
                self.assertEqual(result["emulator_exit_code"], exit_code)
                self.assertEqual(result["command_exit_code"], 0)
                self.assertEqual(result["command_status"], "FAIL")
                self.assertEqual(result["status"], "BLOCKED_ENV")

    def test_deadline_is_blocked_not_pass(self):
        code, result = self.exercise(boot=False)
        self.assertEqual(code, 2)
        self.assertEqual(result["status"], "BLOCKED_ENV")
        self.assertEqual(result["reason"], "Boot deadline exceeded")

    def test_creation_failure_has_nonzero_exit(self):
        code, result = self.exercise(create=False)
        self.assertEqual(code, 2)
        self.assertEqual(result["status"], "BLOCKED_ENV")
        self.assertEqual(result["command_status"], "NOT_RUN")

    def test_command_failure_is_preserved(self):
        code, result = self.exercise(command=[sys.executable, "-c", "raise SystemExit(7)"])
        self.assertEqual(code, 2)
        self.assertEqual(result["command_status"], "FAIL")
        self.assertEqual(result["command_exit_code"], 7)

    def interrupted_command(self, *, terminate):
        with tempfile.TemporaryDirectory() as temporary:
            entered, cleaned = Path(temporary) / "entered", Path(temporary) / "cleaned"
            command = [
                sys.executable,
                "-c",
                (
                    "from pathlib import Path; import time\n"
                    f"Path({str(entered)!r}).touch()\n"
                    "try: time.sleep(30)\n"
                    f"finally: Path({str(cleaned)!r}).touch()\n"
                ),
            ]
            code, result = self.exercise(
                command=command,
                command_timeout=1 if not terminate else 10,
                interrupt=entered if terminate else None,
            )
            self.assertEqual(code, 2)
            self.assertEqual(result["command_status"], "FAIL")
            self.assertTrue(result["command_stopped"])
            self.assertTrue(cleaned.exists(), "Child fixture cleanup must run before stopping AVD")
            self.assertEqual(
                result["reason"], "Probe interrupted" if terminate else "Command deadline exceeded"
            )

    def test_command_deadline_cleans_command_emulator_and_adb(self):
        self.interrupted_command(terminate=False)

    def test_sigterm_cleans_command_emulator_and_adb_and_records_failure(self):
        self.interrupted_command(terminate=True)


class ReleaseIsolationTests(unittest.TestCase):
    def test_scans_secondary_dex_and_binary_resources(self):
        with tempfile.TemporaryDirectory() as directory:
            apk = Path(directory) / "synthetic.apk"
            with zipfile.ZipFile(apk, "w") as archive:
                archive.writestr("classes.dex", b"ordinary classes")
                archive.writestr("classes2.dex", b"CvcAcceptanceActivity")
                archive.writestr("resources.arsc", "sallimbook_cloud_ca".encode("utf-16-le"))
            result = inspect_release(apk)
            self.assertEqual(result["status"], "FAIL")
            self.assertEqual(
                {match["entry"] for match in result["matches"]}, {"classes2.dex", "resources.arsc"}
            )

    def test_detects_test_only_asset_names_even_without_content_marker(self):
        with tempfile.TemporaryDirectory() as directory:
            apk = Path(directory) / "synthetic.apk"
            with zipfile.ZipFile(apk, "w") as archive:
                archive.writestr("classes.dex", b"ordinary classes")
                archive.writestr("assets/sallimbook_cloud_authenticated_home.js", b"true")
            self.assertEqual(inspect_release(apk)["status"], "FAIL")

    def test_absent_markers_are_only_structural_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            apk = Path(directory) / "synthetic.apk"
            with zipfile.ZipFile(apk, "w") as archive:
                archive.writestr("classes.dex", b"ordinary classes")
            self.assertEqual(inspect_release(apk)["status"], "PASS")


if __name__ == "__main__":
    unittest.main()
