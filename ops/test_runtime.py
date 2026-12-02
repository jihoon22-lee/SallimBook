"""Run actual API and DB in a new disposable Compose project with no host ports."""

import argparse
import json
import secrets
import subprocess
import tempfile
from pathlib import Path
from uuid import uuid4

from ops.backup import OperationError
from ops.build_context import REVISION_LABEL
from ops.deploy import render
from ops.preflight import verify_image_details


def run(command, *, report=False):
    result = subprocess.run(command, capture_output=True, text=True, timeout=180)
    if result.returncode:
        if report:
            print(result.stdout[-2000:])
            print(result.stderr[-2000:])
        raise RuntimeError("Isolated runtime command failed")
    if report:
        print(result.stdout.strip())
    return result.stdout


def main(image):
    inspected = json.loads(run(["docker", "image", "inspect", image]))[0]
    revision = (inspected.get("Config", {}).get("Labels") or {}).get(REVISION_LABEL)
    if not revision:
        raise RuntimeError("Source-labelled application image required")
    verify_image_details([inspected], revision=revision, role="api")
    for wanted_revision, wanted_role in (
        ("b" * 40 if revision != "b" * 40 else "c" * 40, "api"),
        (revision, "web"),
    ):
        try:
            verify_image_details([inspected], revision=wanted_revision, role=wanted_role)
        except OperationError:
            pass
        else:
            raise AssertionError("Actual image accepted a mismatched revision or role")
    image_id = inspected["Id"]
    cold = subprocess.run(
        [
            "docker", "run", "--rm", "--network", "none", "--read-only",
            "--entrypoint", "python", image_id, "-m", "ops.health", "api",
        ],
        capture_output=True, timeout=15, check=False,
    )
    assert cold.returncode == 1, "Cold readiness unexpectedly passed: api"
    project = "sallimbook-ops-smoke-" + uuid4().hex[:12]
    with tempfile.TemporaryDirectory(prefix=project + "-") as temporary:
        directory = Path(temporary)
        password = secrets.token_urlsafe(32)
        admin_password = secrets.token_urlsafe(32)
        database = "sallimbook_ops_" + uuid4().hex[:12] + "_test"
        env = directory / "synthetic.env"
        env.write_text(
            "SALLIMBOOK_DATABASE_URL=postgresql+psycopg://sallimbook_app:"
            + password
            + "@db:5432/"
            + database
            + "\n"
        )
        env.chmod(0o600)
        migration_env = directory / "synthetic-migration.env"
        migration_env.write_text(
            "SALLIMBOOK_DATABASE_URL=postgresql+psycopg://sallimbook_admin:"
            + admin_password
            + "@db:5432/"
            + database
            + "\n"
        )
        migration_env.chmod(0o600)
        init_env = directory / "synthetic-init.env"
        init_env.write_text(
            "OPS_DB_PASSWORD="
            + password
            + "\nOPS_ADMIN_DB_PASSWORD="
            + admin_password
            + "\nOPS_DATABASE="
            + database
            + "\n"
        )
        init_env.chmod(0o600)
        config = {
            "format": 1,
            "project": "sallimbook-staging",
            "fqdn": "synthetic.example.ts.net",
            "certificate_sha256": ":".join(["AB"] * 32),
            "api_image": "example.invalid/api:test@" + image_id,
            "web_image": "example.invalid/web:test@sha256:" + "1" * 64,
            "runtime_directory": str(directory / "sallimbook-staging"),
            "version_code": 26,
            "version_name": "2.1.0",
            "source_commit": revision,
        }
        production = render(config)["compose.json"]
        services = {name: production["services"][name] for name in ("api", "db")}
        services["api"]["image"] = image_id
        services["api"]["restart"] = "no"
        services["api"]["healthcheck"]["interval"] = "1s"
        services["api"]["healthcheck"]["retries"] = 1
        services["api"]["env_file"] = [str(env)]
        services["api"]["healthcheck"]["start_period"] = "10s"
        services["api"]["environment"].update(
            SALLIMBOOK_ENVIRONMENT="test", SALLIMBOOK_OPS_SYNTHETIC="1"
        )
        services["api"]["volumes"] = [
            "synthetic_secrets:/run/secrets:ro",
            "synthetic_documents:/srv/documents",
        ]
        services["db"]["environment"]["POSTGRES_DB"] = database
        services["db"]["healthcheck"]["test"][-1] = database
        services["db"]["volumes"] = [
            "db_data:/var/lib/postgresql",
            "synthetic_secrets:/run/secrets:ro",
        ]
        services["db"]["restart"] = "no"
        services["db"]["command"][2] = "cluster_name=" + project
        init = """import base64,json,os,pathlib
for name in ['/run/secrets','/srv/documents','/run/operator']:
 p=pathlib.Path(name); p.mkdir(exist_ok=True); p.chmod(0o700); os.chown(p,10001,10001)
p=pathlib.Path('/run/secrets/field-keyring.json')
p.write_text(json.dumps({'schema_version':1,'active_key_version':1,'keys':{'1':base64.b64encode(bytes(range(32))).decode()}}))
p.chmod(0o600); os.chown(p,10001,10001)
p=pathlib.Path('/run/secrets/db-admin-password')
p.write_text(os.environ['OPS_ADMIN_DB_PASSWORD']); p.chmod(0o600)
p=pathlib.Path('/run/operator/app-db-password')
p.write_text(os.environ['OPS_DB_PASSWORD']); p.chmod(0o600); os.chown(p,10001,10001)
p=pathlib.Path('/run/operator/admin-service.conf')
p.write_text('[sallimbook]\\nhost=db\\nport=5432\\nuser=sallimbook_admin\\nsslmode=disable\\ndbname='+os.environ['OPS_DATABASE']+'\\npassword='+os.environ['OPS_ADMIN_DB_PASSWORD']+'\\n')
p.chmod(0o600); os.chown(p,10001,10001)
"""
        services["init"] = {
            "image": image_id,
            "user": "0:0",
            "network_mode": "none",
            "restart": "no",
            "env_file": [str(init_env)],
            "volumes": [
                "synthetic_secrets:/run/secrets",
                "synthetic_documents:/srv/documents",
                "operator_secrets:/run/operator",
            ],
            "entrypoint": ["python", "-c", init],
            "mem_limit": "128m",
        }
        services["migrate"] = {
            "image": image_id,
            "user": "10001:10001",
            "read_only": True,
            "networks": ["database"],
            "env_file": [str(migration_env)],
            "profiles": ["tools"],
            "command": [
                "alembic",
                "-c",
                "/opt/sallimbook/alembic.ini",
                "upgrade",
                "head",
            ],
        }
        services["provision"] = {
            "image": image_id,
            "user": "10001:10001",
            "read_only": True,
            "networks": ["database"],
            "volumes": ["operator_secrets:/run/operator:ro"],
            "profiles": ["tools"],
            "command": [
                "python",
                "-m",
                "ops.database",
                "provision",
                "--admin-service-file",
                "/run/operator/admin-service.conf",
                "--application-password-file",
                "/run/operator/app-db-password",
            ],
        }
        services["privilege_probe"] = {
            **services["provision"],
            "env_file": [str(env)],
            "environment": {"SALLIMBOOK_OPS_SYNTHETIC": "1"},
            "command": [
                "python",
                "-m",
                "ops.runtime_privilege_probe",
                "--admin-service-file",
                "/run/operator/admin-service.conf",
            ],
        }
        compose = {
            "name": project,
            "services": services,
            "networks": {"app": {"internal": True}, "database": {"internal": True}},
            "volumes": {
                name: {}
                for name in (
                    "db_data",
                    "synthetic_secrets",
                    "synthetic_documents",
                    "operator_secrets",
                )
            },
        }
        compose_file = directory / "compose.json"
        compose_file.write_text(json.dumps(compose))
        command = ["docker", "compose", "-p", project, "-f", str(compose_file)]
        try:
            run(command + ["run", "--rm", "init"])
            run(command + ["up", "-d", "--wait", "db"])
            run(command + ["run", "--rm", "--no-deps", "migrate"])
            run(command + ["run", "--rm", "--no-deps", "provision"])
            run(command + ["run", "--rm", "--no-deps", "privilege_probe"], report=True)
            run(command + ["up", "-d", "--wait", "--wait-timeout", "90", "api"])
            run(
                command + ["exec", "-T", "api", "python", "-m", "ops.runtime_probe"],
                report=True,
            )
            api_id = run(command + ["ps", "-q", "api"]).strip()
            state = json.loads(run(["docker", "inspect", api_id]))[0]
            assert state["HostConfig"]["ReadonlyRootfs"] is True
            assert state["HostConfig"]["Memory"] == state["HostConfig"]["MemorySwap"]
            assert not state["HostConfig"]["PortBindings"]
            assert state["State"]["Health"]["Status"] == "healthy"
            assert state["Config"]["User"] == "10001:10001"
            print(
                "PASS: image startup/migration/readiness, production UID/mount/memory; "
                "no published ports, node, real account, or real key"
            )
        finally:
            run(command + ["down", "--volumes", "--remove-orphans"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True)
    main(parser.parse_args().image)
