"""Container readiness check for the SallimBook API service."""

import argparse
import urllib.request


def check(mode: str = "api") -> None:
    if mode != "api":
        raise ValueError("Unknown container readiness mode")
    with urllib.request.urlopen("http://127.0.0.1:8000/api/v1/ready", timeout=2) as response:
        if response.status != 200:
            raise RuntimeError("API database readiness failed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", nargs="?", default="api", choices=("api",))
    try:
        check(parser.parse_args().mode)
    except Exception:
        raise SystemExit("Container readiness check failed") from None
