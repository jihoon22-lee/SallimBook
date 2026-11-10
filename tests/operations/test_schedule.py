"""Validate systemd artifacts with synthetic files and mocked systemctl only."""

import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from ops import automation, backup, schedule
from tests.operations.test_automation import configuration, private

WRG_STARTUP = "sallimbook-prod-startup.service"
# Published WRG launcher contract, intentionally independent of the implementation.
WRG_LAUNCH = """# WSL Resource Guard decides whether this startup may run: autostart on, or an
# explicit start in this boot, and not stopped in this boot. Keeps the user
# manager and timers that Require= this unit from bypassing autostart-off.
[Unit]
ConditionPathExists=|/var/lib/wrg-shared/launch/compose-sallimbook-prod
ConditionPathExists=|/run/wrg-services/launch/compose-sallimbook-prod.start
ConditionPathExists=!/run/wrg-services/launch/compose-sallimbook-prod.stop
"""


class ScheduleTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.config = configuration(self.root, project="sallimbook-prod")
        self.configuration = private(self.root / "configuration.json", self.config)
        self.sha = backup.digest(self.configuration)
        self.directory = self.root / "rendered"
        self.destination = self.root / "user-units"
        self.runner = MagicMock()
        self.calls = []

        def command(args, **kwargs):
            self.calls.append([str(value) for value in args])
            if args[0] == "git":
                return self.config["operator_source_commit"] if args[1] == "rev-parse" else ""
            if args[1:] == ["--user", "unit-paths"]:
                return str(self.destination) + "\n"
            if args[1:4] == ["--user", "show", "--property=DropInPaths"]:
                directory = self.destination / (args[-1] + ".d")
                return " ".join(str(path) for path in sorted(directory.glob("*.conf"))) + "\n"
            return ""

        self.runner.run.side_effect = command
        self.enterContext(patch.object(schedule, "load_config", return_value=self.config))
        self.enterContext(patch.object(schedule, "unit_directory", return_value=self.destination))
        schedule.render(self.configuration, self.sha, self.directory)

    def test_render_is_pinned_and_never_installs_or_activates(self):
        self.assertEqual(len(list(self.directory.glob("*.service"))), 5)
        self.assertEqual(len(list(self.directory.glob("*.timer"))), 4)
        self.assertFalse(self.destination.exists())
        for path in self.directory.glob("*.service"):
            value = path.read_text()
            self.assertIn("--sha256 " + self.sha, value)
            self.assertIn("UMask=0077", value)
            self.assertNotIn("/bin/sh", value)
            if "startup" not in path.name:
                self.assertIn("RestartPreventExitStatus=1", value)
        for path in self.directory.glob("*.timer"):
            self.assertIn("Asia/Seoul", path.read_text())
            self.assertIn("Persistent=true", path.read_text())

    def test_only_health_requires_startup(self):
        """A failed startup must not skip the backup or the refresh that repairs the scanner."""
        project = self.config["project"]
        rendered = schedule.units(self.config, self.configuration, "d" * 64)
        startup = project + "-startup.service\nAfter=" + project + "-startup.service\n"
        self.assertIn("Requires=" + startup, rendered[project + "-health.service"])
        for task in ("backup", "restore-check", "cvd-refresh"):
            unit = rendered[project + "-" + task + ".service"]
            self.assertIn("Wants=" + startup, unit)
            self.assertNotIn("Requires=", unit)
        self.assertNotIn("startup.service", rendered[project + "-startup.service"])

    def test_validate_checks_all_files_without_systemctl(self):
        schedule.validate(self.directory, runner=self.runner)
        self.assertTrue(
            any(call[:3] == ["/usr/bin/systemd-analyze", "--user", "verify"] for call in self.calls)
        )
        self.assertFalse(any(call[0] == "/usr/bin/systemctl" for call in self.calls))
        path = next(self.directory.glob("*.service"))
        path.write_text(path.read_text() + "ExecStartPost=/bin/false\n")
        with self.assertRaisesRegex(automation.AutomationError, "SCHEDULE_CHANGED"):
            schedule.validate(self.directory, runner=self.runner)

    def test_install_only_new_files_and_reload(self):
        result = schedule.install(self.directory, runner=self.runner)
        self.assertEqual(result["status"], "installed-inactive")
        self.assertEqual(len(list(self.destination.iterdir())), 9)
        self.assertEqual(
            [call for call in self.calls if call[0] == "/usr/bin/systemctl"],
            [["/usr/bin/systemctl", "--user", "daemon-reload"]],
        )
        with self.assertRaisesRegex(automation.AutomationError, "ALREADY_INSTALLED"):
            schedule.install(self.directory, runner=self.runner)

    def test_existing_unit_or_dropin_is_preserved(self):
        self.destination.mkdir()
        name = self.config["project"] + "-backup.service"
        path = private(self.destination / name, "existing user unit")
        with self.assertRaisesRegex(automation.AutomationError, "UNIT_ALREADY_EXISTS"):
            schedule.install(self.directory, runner=self.runner)
        self.assertEqual(path.read_text(), "existing user unit")
        self.assertEqual(len(list(self.destination.iterdir())), 1)
        path.unlink()
        (self.destination / (name + ".d")).mkdir()
        with self.assertRaisesRegex(automation.AutomationError, "UNIT_ALREADY_EXISTS"):
            schedule.install(self.directory, runner=self.runner)

    def test_activate_is_explicit_and_only_enables_five_own_units(self):
        schedule.install(self.directory, runner=self.runner)
        self.calls.clear()
        result = schedule.activate(self.directory, runner=self.runner)
        enabled = [call[-1] for call in self.calls if "enable" in call]
        self.assertEqual(enabled, result["units"])
        self.assertEqual(len(enabled), 5)
        self.assertEqual(enabled[0], self.config["project"] + "-startup.service")
        self.assertTrue(all(name.startswith(self.config["project"] + "-") for name in enabled))
        self.assertFalse(any("loginctl" in arg for call in self.calls for arg in call))

    def test_activation_rejects_changed_installation(self):
        schedule.install(self.directory, runner=self.runner)
        name = self.config["project"] + "-backup.service"
        (self.destination / name).write_text("changed by user")
        with self.assertRaisesRegex(automation.AutomationError, "INSTALLED_UNIT_CHANGED"):
            schedule.activate(self.directory, runner=self.runner)
        self.assertFalse(any("enable" in call for call in self.calls))

    def test_partial_activation_rolls_back_only_attempted_own_units(self):
        schedule.install(self.directory, runner=self.runner)
        original = self.runner.run.side_effect

        def command(args, **kwargs):
            if "enable" in args and "backup.timer" in args[-1]:
                self.calls.append(args)
                raise automation.AutomationError("COMMAND_FAILED")
            return original(args, **kwargs)

        self.runner.run.side_effect = command
        with self.assertRaises(automation.AutomationError):
            schedule.activate(self.directory, runner=self.runner)
        disabled = [call[-1] for call in self.calls if "disable" in call]
        self.assertEqual(
            disabled,
            [self.config["project"] + "-backup.timer", self.config["project"] + "-startup.service"],
        )
        self.assertFalse((self.directory / "activation.json").exists())

    def test_failed_disable_does_not_skip_remaining_rollback_and_is_recorded(self):
        schedule.install(self.directory, runner=self.runner)
        original = self.runner.run.side_effect

        def command(args, **kwargs):
            if ("enable" in args and "health.timer" in args[-1]) or (
                "disable" in args and "health.timer" in args[-1]
            ):
                self.calls.append(args)
                raise automation.AutomationError("COMMAND_FAILED")
            return original(args, **kwargs)

        self.runner.run.side_effect = command
        with self.assertRaisesRegex(automation.AutomationError, "ACTIVATION_ROLLBACK_INCOMPLETE"):
            schedule.activate(self.directory, runner=self.runner)
        disabled = [call[-1] for call in self.calls if "disable" in call]
        prefix = self.config["project"] + "-"
        self.assertEqual(
            disabled, [prefix + "health.timer", prefix + "backup.timer", prefix + "startup.service"]
        )
        failure = automation.read_json(self.directory / "activation-failed.json")
        self.assertEqual(failure["rollback_failed"], [prefix + "health.timer"])
        self.assertEqual(
            failure["rollback_completed"], [prefix + "backup.timer", prefix + "startup.service"]
        )
        self.assertFalse((self.directory / "activation.json").exists())

    def test_manifest_cannot_introduce_arbitrary_unit(self):
        path = self.directory / "schedule.json"
        value = json.loads(path.read_text())
        value["files"]["existing.service"] = "0" * 64
        private(path, value)
        with self.assertRaisesRegex(automation.AutomationError, "SCHEDULE_FILES"):
            schedule.validate(self.directory, runner=self.runner)

    def test_rollback_renders_a_fresh_directory_from_the_same_configuration(self):
        schedule.install(self.directory, runner=self.runner)
        schedule.activate(self.directory, runner=self.runner)
        # The operator removes the switched units first; the used directory stays refused.
        for path in self.destination.iterdir():
            if path.is_dir():
                shutil.rmtree(path)
            else:
                path.unlink()
        with self.assertRaisesRegex(automation.AutomationError, "SCHEDULE_ALREADY_INSTALLED"):
            schedule.install(self.directory, runner=self.runner)
        with self.assertRaises(FileExistsError):
            schedule.render(self.configuration, self.sha, self.directory)
        fresh = self.root / "rollback-schedule"
        schedule.render(self.configuration, self.sha, fresh)
        schedule.validate(fresh, runner=self.runner)
        self.assertEqual(schedule.install(fresh, runner=self.runner)["units"], 9)
        self.assertEqual(len(schedule.activate(fresh, runner=self.runner)["units"]), 5)
        self.assertTrue((fresh / "activation.json").exists())

    def test_rendered_schedule_has_no_pre_step_and_no_dropin(self):
        # `Restart=on-failure` also applies to ExecStartPre, and RestartPreventExitStatus covers
        # only the main process, so a pre-step failing on DISK_SPACE_LOW would retry every
        # minute. The disk check is the first step of the health task instead.
        project = self.config["project"]
        self.assertEqual(sorted(path.name for path in self.directory.glob("*.d")), [])
        self.assertEqual(sorted(path.name for path in self.directory.glob("**/*.conf")), [])
        for path in self.directory.glob("*.service"):
            self.assertNotIn("ExecStartPre", path.read_text())
        health = (self.directory / (project + "-health.service")).read_text()
        self.assertIn("RestartPreventExitStatus=1", health)
        self.assertIn(f"TimeoutStartSec={automation.LIMITS['health']}\n", health)
        record = automation.read_json(self.directory / "schedule.json")
        self.assertEqual(len(record["files"]), 9)

    def test_activate_still_refuses_a_foreign_dropin(self):
        project = self.config["project"]
        schedule.install(self.directory, runner=self.runner)
        folder = self.destination / (project + "-health.service.d")
        folder.mkdir(mode=0o700)
        private(folder / "backup-pause-disk-check.conf", "[Service]\nExecStartPre=/bin/true\n")
        with self.assertRaisesRegex(automation.AutomationError, "INSTALLED_UNIT_CHANGED"):
            schedule.activate(self.directory, runner=self.runner)
        shutil.rmtree(folder)
        # A drop-in systemd loads from a path this tool never wrote.
        original = self.runner.run.side_effect
        self.runner.run.side_effect = lambda args, **kwargs: (
            f"/etc/systemd/user/{args[-1]}.d/50.conf\n"
            if args[1:4] == ["--user", "show", "--property=DropInPaths"]
            else original(args, **kwargs)
        )
        self.calls.clear()
        with self.assertRaisesRegex(automation.AutomationError, "INSTALLED_UNIT_OVERRIDE"):
            schedule.activate(self.directory, runner=self.runner)
        self.assertFalse(any("enable" in call for call in self.calls))
        self.assertFalse((self.directory / "activation.json").exists())

    def test_handmade_health_dropin_blocks_install_and_is_preserved(self):
        existing = self.destination / (self.config["project"] + "-health.service.d")
        existing.mkdir(parents=True)
        handmade = private(
            existing / "backup-pause-disk-check.conf", "[Service]\nExecStartPre=/bin/true\n"
        )
        with self.assertRaisesRegex(automation.AutomationError, "UNIT_ALREADY_EXISTS"):
            schedule.install(self.directory, runner=self.runner)
        self.assertEqual(handmade.read_text(), "[Service]\nExecStartPre=/bin/true\n")
        self.assertEqual([path.name for path in self.destination.iterdir()], [existing.name])

    def wrg_dropin(self, *, root=None, unit=WRG_STARTUP, content=WRG_LAUNCH):
        folder = (root or self.destination) / (unit + ".d")
        folder.mkdir(parents=True, exist_ok=True)
        folder.chmod(0o755)
        return private(folder / "wrg-launch.conf", content)

    def assert_wrg_preserved(self, path, inode):
        self.assertEqual(path.read_text(), WRG_LAUNCH)
        self.assertEqual(path.stat().st_ino, inode)
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(path.parent.stat().st_mode & 0o777, 0o755)

    def test_exact_wrg_guard_survives_install_and_activate_without_rewriting(self):
        dropin = self.wrg_dropin()
        inode = dropin.stat().st_ino
        self.assertEqual(schedule.install(self.directory, runner=self.runner)["units"], 9)
        self.assertEqual(len(schedule.activate(self.directory, runner=self.runner)["units"]), 5)
        self.assert_wrg_preserved(dropin, inode)

    def test_install_refuses_changed_wrg_guard_without_writing_units(self):
        dropin = self.wrg_dropin(content=WRG_LAUNCH.replace("ConditionPathExists=!", "# disabled "))
        content = dropin.read_bytes()
        with self.assertRaisesRegex(automation.AutomationError, "UNIT_ALREADY_EXISTS"):
            schedule.install(self.directory, runner=self.runner)
        self.assertEqual(dropin.read_bytes(), content)
        self.assertFalse(any(self.destination.glob("*.service")))
        self.assertFalse(any("daemon-reload" in call for call in self.calls))

    def test_install_refuses_extra_files_or_directories_next_to_wrg_guard(self):
        dropin = self.wrg_dropin()
        for name, is_directory in (("extra.conf", False), (".hidden", False), ("nested", True)):
            with self.subTest(name=name):
                extra = dropin.parent / name
                extra.mkdir() if is_directory else extra.write_text("unexpected")
                with self.assertRaisesRegex(automation.AutomationError, "UNIT_ALREADY_EXISTS"):
                    schedule.install(self.directory, runner=self.runner)
                extra.rmdir() if is_directory else extra.unlink()
        self.assertEqual(dropin.read_text(), WRG_LAUNCH)

    def test_install_refuses_wrg_guard_with_unexpected_permissions(self):
        dropin = self.wrg_dropin()
        for file_mode, directory_mode in ((0o644, 0o755), (0o400, 0o755), (0o600, 0o777)):
            with self.subTest(file_mode=file_mode, directory_mode=directory_mode):
                dropin.chmod(file_mode)
                dropin.parent.chmod(directory_mode)
                with self.assertRaisesRegex(automation.AutomationError, "UNIT_ALREADY_EXISTS"):
                    schedule.install(self.directory, runner=self.runner)

    def test_install_refuses_symlinked_or_hardlinked_wrg_guard(self):
        dropin = self.wrg_dropin()
        target = self.root / "original.conf"
        dropin.rename(target)
        dropin.symlink_to(target)
        with self.assertRaisesRegex(automation.AutomationError, "UNIT_ALREADY_EXISTS"):
            schedule.install(self.directory, runner=self.runner)
        dropin.unlink()
        os.link(target, dropin)
        with self.assertRaisesRegex(automation.AutomationError, "UNIT_ALREADY_EXISTS"):
            schedule.install(self.directory, runner=self.runner)

    def test_install_refuses_symlinked_wrg_directory(self):
        dropin = self.wrg_dropin()
        original_directory = self.root / "original-guard"
        dropin.parent.rename(original_directory)
        dropin.parent.symlink_to(original_directory, target_is_directory=True)
        with self.assertRaisesRegex(automation.AutomationError, "UNIT_ALREADY_EXISTS"):
            schedule.install(self.directory, runner=self.runner)

    def test_install_refuses_wrg_guard_on_another_unit_or_search_path(self):
        for unit in ("sallimbook-prod-health.service", "sallimbook-staging-startup.service"):
            with self.subTest(unit=unit):
                dropin = self.wrg_dropin(unit=unit)
                with self.assertRaisesRegex(automation.AutomationError, "UNIT_ALREADY_EXISTS"):
                    schedule.check_collisions([unit], self.runner)
                shutil.rmtree(dropin.parent)
        vendor = self.root / "vendor-units"
        self.wrg_dropin(root=vendor)
        original = self.runner.run.side_effect
        self.runner.run.side_effect = lambda args, **kwargs: (
            str(vendor) + "\n" + str(self.destination) + "\n"
            if args[1:] == ["--user", "unit-paths"] else original(args, **kwargs)
        )
        with self.assertRaisesRegex(automation.AutomationError, "UNIT_ALREADY_EXISTS"):
            schedule.install(self.directory, runner=self.runner)

    def test_install_failure_keeps_wrg_guard_while_removing_only_new_units(self):
        dropin = self.wrg_dropin()
        inode = dropin.stat().st_ino
        original = self.runner.run.side_effect

        def command(args, **kwargs):
            if "daemon-reload" in args:
                raise automation.AutomationError("COMMAND_FAILED")
            return original(args, **kwargs)

        self.runner.run.side_effect = command
        with self.assertRaisesRegex(automation.AutomationError, "COMMAND_FAILED"):
            schedule.install(self.directory, runner=self.runner)
        self.assertEqual(list(self.destination.iterdir()), [dropin.parent])
        self.assert_wrg_preserved(dropin, inode)
        self.assertFalse((self.directory / "installation.json").exists())

    def test_activation_failure_keeps_wrg_guard_through_rollback(self):
        dropin = self.wrg_dropin()
        inode = dropin.stat().st_ino
        schedule.install(self.directory, runner=self.runner)
        original = self.runner.run.side_effect

        def command(args, **kwargs):
            if "enable" in args and args[-1].endswith("backup.timer"):
                raise automation.AutomationError("COMMAND_FAILED")
            return original(args, **kwargs)

        self.runner.run.side_effect = command
        with self.assertRaisesRegex(automation.AutomationError, "COMMAND_FAILED"):
            schedule.activate(self.directory, runner=self.runner)
        self.assert_wrg_preserved(dropin, inode)
        self.assertTrue((self.directory / "activation-failed.json").exists())
        self.assertFalse((self.directory / "activation.json").exists())

    def test_guard_changed_during_install_reload_aborts_without_rewriting_it(self):
        dropin = self.wrg_dropin()
        original = self.runner.run.side_effect

        def command(args, **kwargs):
            if "daemon-reload" in args:
                dropin.write_text("changed by its owner\n")
            return original(args, **kwargs)

        self.runner.run.side_effect = command
        with self.assertRaisesRegex(automation.AutomationError, "WRG_LAUNCH_CHANGED"):
            schedule.install(self.directory, runner=self.runner)
        self.assertEqual(dropin.read_text(), "changed by its owner\n")
        self.assertEqual(list(self.destination.iterdir()), [dropin.parent])
        self.assertFalse((self.directory / "installation.json").exists())

    def test_activate_rejects_guard_removed_since_install_before_enabling_any_unit(self):
        dropin = self.wrg_dropin()
        schedule.install(self.directory, runner=self.runner)
        dropin.unlink()
        dropin.parent.rmdir()
        with self.assertRaisesRegex(automation.AutomationError, "INSTALLED_UNIT_CHANGED"):
            schedule.activate(self.directory, runner=self.runner)
        self.assertFalse(any("enable" in call for call in self.calls))

    def test_activate_rejects_changed_guard_or_additional_loaded_override(self):
        dropin = self.wrg_dropin()
        schedule.install(self.directory, runner=self.runner)
        dropin.write_text(WRG_LAUNCH + "ConditionPathExists=\n")
        with self.assertRaisesRegex(automation.AutomationError, "INSTALLED_UNIT_CHANGED"):
            schedule.activate(self.directory, runner=self.runner)
        dropin.write_text(WRG_LAUNCH)
        original = self.runner.run.side_effect
        self.runner.run.side_effect = lambda args, **kwargs: (
            str(dropin) + " /run/systemd/user/foreign.conf\n"
            if args[1:4] == ["--user", "show", "--property=DropInPaths"]
            and args[-1] == WRG_STARTUP else original(args, **kwargs)
        )
        with self.assertRaisesRegex(automation.AutomationError, "INSTALLED_UNIT_OVERRIDE"):
            schedule.activate(self.directory, runner=self.runner)
        self.assertFalse(any("enable" in call for call in self.calls))

    def test_activate_requires_systemd_to_have_loaded_the_present_guard(self):
        dropin = self.wrg_dropin()
        schedule.install(self.directory, runner=self.runner)
        original = self.runner.run.side_effect
        self.runner.run.side_effect = lambda args, **kwargs: (
            "" if args[1:4] == ["--user", "show", "--property=DropInPaths"]
            else original(args, **kwargs)
        )
        with self.assertRaisesRegex(automation.AutomationError, "INSTALLED_UNIT_OVERRIDE"):
            schedule.activate(self.directory, runner=self.runner)
        self.assertEqual(dropin.read_text(), WRG_LAUNCH)
        self.assertFalse(any("enable" in call for call in self.calls))

    def test_activate_rejects_an_extra_file_added_beside_the_guard(self):
        dropin = self.wrg_dropin()
        schedule.install(self.directory, runner=self.runner)
        private(dropin.parent / ".unexpected", "not even a systemd conf file")
        with self.assertRaisesRegex(automation.AutomationError, "INSTALLED_UNIT_CHANGED"):
            schedule.activate(self.directory, runner=self.runner)
        self.assertFalse(any("enable" in call for call in self.calls))

    def test_guard_changed_during_systemd_query_is_rechecked_before_activation(self):
        dropin = self.wrg_dropin()
        schedule.install(self.directory, runner=self.runner)
        original = self.runner.run.side_effect

        def command(args, **kwargs):
            result = original(args, **kwargs)
            if args[1:4] == ["--user", "show", "--property=DropInPaths"]:
                dropin.write_text(WRG_LAUNCH + "ConditionPathExists=\n")
            return result

        self.runner.run.side_effect = command
        with self.assertRaisesRegex(automation.AutomationError, "INSTALLED_UNIT_CHANGED"):
            schedule.activate(self.directory, runner=self.runner)
        self.assertFalse(any("enable" in call for call in self.calls))

    def test_guard_added_after_standalone_install_is_allowed_when_loaded(self):
        schedule.install(self.directory, runner=self.runner)
        dropin = self.wrg_dropin()
        inode = dropin.stat().st_ino
        schedule.activate(self.directory, runner=self.runner)
        self.assert_wrg_preserved(dropin, inode)
