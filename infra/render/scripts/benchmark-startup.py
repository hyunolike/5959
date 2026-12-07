#!/usr/bin/env python3
"""Compare Modulith verification using isolated, empty local databases only."""

import argparse
import json
import math
import signal
import statistics
import subprocess
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path


def docker(*args, timeout=30, with_stderr=False):
    result = subprocess.run(
        ["docker", *args], text=True, capture_output=True, timeout=timeout, check=False
    )
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or result.stdout.strip())
    return (result.stdout + (result.stderr if with_stderr else "")).strip()


def request_json(url, timeout):
    with urllib.request.urlopen(url, timeout=timeout) as response:
        if response.status != 200:
            raise RuntimeError(f"expected HTTP 200, received {response.status}")
        return json.load(response)


def wait_for_liveness(url, deadline, running):
    while time.monotonic() < deadline:
        if not running():
            raise RuntimeError("API container exited before liveness became UP")
        try:
            body = request_json(url, min(2, max(0.01, deadline - time.monotonic())))
            if isinstance(body, dict) and body.get("status") == "UP":
                return
        except (OSError, ValueError, RuntimeError, urllib.error.URLError):
            pass
        time.sleep(min(0.5, max(0, deadline - time.monotonic())))
    raise TimeoutError("liveness did not become UP before the deadline")


def check_feed(url, timeout):
    body = request_json(url, timeout)
    if not isinstance(body, dict) or body.get("success") is not True:
        raise RuntimeError("first feed response was not successful")
    data = body.get("data")
    if not isinstance(data, dict) or not isinstance(data.get("items"), list):
        raise RuntimeError("first feed response did not contain data.items")


def trial(args, network, verification, index):
    suffix = uuid.uuid4().hex[:10]
    db, api = f"ogu-start-db-{suffix}", f"ogu-start-api-{suffix}"
    result = {"pair": index, "verification": verification, "status": "failed"}
    try:
        docker("run", "-d", "--name", db, "--network", network,
               "-e", "POSTGRES_DB=ogu", "-e", "POSTGRES_USER=ogu",
               "-e", "POSTGRES_PASSWORD=benchmark-only", "pgvector/pgvector:pg17")
        db_deadline = time.monotonic() + 60
        while True:
            try:
                docker("exec", db, "pg_isready", "-U", "ogu", "-d", "ogu")
                break
            except RuntimeError:
                if time.monotonic() >= db_deadline:
                    raise TimeoutError("benchmark database did not become ready")
                time.sleep(0.5)

        env = {
            "SPRING_PROFILES_ACTIVE": "prod",
            "SPRING_MODULITH_RUNTIME_VERIFICATION_ENABLED": str(verification).lower(),
            "DB_URL": f"jdbc:postgresql://{db}:5432/ogu",
            "DB_USERNAME": "ogu", "DB_PASSWORD": "benchmark-only",
            "JWT_SECRET": "startup-benchmark-only-0123456789-0123456789",
            "OGU_BFF_KEY": "startup-benchmark-only",
            "OGU_WEB_ORIGIN": "https://startup.invalid",
            "OGU_SSE_ALLOWED_ORIGINS": "https://startup.invalid",
            "OAUTH_ALLOWED_REDIRECT_URIS": "https://startup.invalid/api/auth/oauth/google/callback",
            "KAKAO_LOGIN_ENABLED": "false", "GOOGLE_CLIENT_ID": "startup-only",
            "GOOGLE_CLIENT_SECRET": "startup-only", "AI_API_KEY": "startup-only",
            "AI_BASE_URL": "http://127.0.0.1:9/v1",
            "AI_COMPANION_ENABLED": "false", "AI_COMPANION_POSTING_ENABLED": "false",
            "MAIL_ENABLED": "false",
        }
        if args.require_aot:
            env["JAVA_TOOL_OPTIONS"] = "-XX:AOTMode=on"
        env_args = [arg for key, value in env.items() for arg in ("-e", f"{key}={value}")]
        started = time.monotonic()
        docker("run", "-d", "--name", api, "--network", network,
               "--cpus", str(args.cpus), "--memory=512m", "-p", "127.0.0.1::8080",
               *env_args, args.image)
        port = docker("port", api, "8080/tcp").split(":")[-1]
        base = f"http://127.0.0.1:{port}"
        wait_for_liveness(
            base + "/actuator/health/liveness", started + args.timeout,
            lambda: docker("inspect", "-f", "{{.State.Running}}", api) == "true",
        )
        result["liveness_seconds"] = round(time.monotonic() - started, 3)
        feed_started = time.monotonic()
        check_feed(base + "/api/v1/public/feed", 15)
        result["first_feed_seconds"] = round(time.monotonic() - feed_started, 3)
        result["usable_seconds"] = round(time.monotonic() - started, 3)
        result["memory_after_feed"] = docker("stats", "--no-stream", "--format", "{{.MemUsage}}", api)
        result["status"] = "passed"
        return result
    except BaseException as error:
        result["error"] = f"{type(error).__name__}: {error}"
        raise
    finally:
        # Logs contain fake benchmark settings, never operating credentials or user data.
        try:
            mounts = json.loads(docker("inspect", "-f", "{{json .Mounts}}", db))
            result["database_volumes"] = [m["Name"] for m in mounts if m["Type"] == "volume"]
        except (subprocess.SubprocessError, OSError, RuntimeError, ValueError):
            pass
        try:
            log_path = args.output.parent / f"{args.output.stem}-pair-{index}-{verification}.log"
            log_path.write_text(docker("logs", api, with_stderr=True), encoding="utf-8")
            result["log_file"] = str(log_path)
        except (subprocess.SubprocessError, OSError, RuntimeError):
            pass
        cleanup_errors = []
        for name in (api, db):
            try:
                docker("rm", "-f", "-v", name)
            except (subprocess.SubprocessError, OSError, RuntimeError) as error:
                cleanup_errors.append(f"{name}: {error}")
        if cleanup_errors:
            result["status"] = "failed"
            result["cleanup_errors"] = cleanup_errors
        args.results.append(result)
        args.output.write_text(json.dumps(report(args), indent=2) + "\n", encoding="utf-8")
        print(json.dumps(result), flush=True)
        if cleanup_errors:
            raise RuntimeError("failed to clean up benchmark containers; see the result file")


def report(args):
    summary = {}
    for verification in (True, False):
        samples = [r for r in args.results if r["verification"] == verification and r["status"] == "passed"]
        if samples:
            summary[str(verification).lower()] = {
                metric: statistics.median(r[metric] for r in samples)
                for metric in ("liveness_seconds", "usable_seconds", "first_feed_seconds")
            }
    return {"image": args.image, "cpus": args.cpus, "memory": "512m",
            "aot_required": args.require_aot,
            "pairs_requested": args.runs, "results": args.results, "medians": summary}


def positive_float(value):
    number = float(value)
    if not math.isfinite(number) or number <= 0:
        raise argparse.ArgumentTypeError("must be a finite number greater than zero")
    return number


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True, help="local API image with the production entrypoint")
    parser.add_argument("--runs", type=int, default=3, help="number of on/off pairs (default: 3)")
    parser.add_argument("--cpus", type=positive_float, default=1)
    parser.add_argument("--timeout", type=positive_float, default=180)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--subnet", help="optional unused Docker subnet, if default address pools are exhausted")
    parser.add_argument("--require-aot", action="store_true", help="fail if the JVM cannot use the image's AOT cache")
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("--runs must be greater than zero")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.results = []
    # Freeze the local image ID, so a moved tag cannot alter the comparison mid-run.
    args.image = docker("image", "inspect", "-f", "{{.Id}}", args.image)
    network = "ogu-start-" + uuid.uuid4().hex[:10]
    def terminate(*_):
        raise KeyboardInterrupt("benchmark received SIGTERM")

    signal.signal(signal.SIGTERM, terminate)
    try:
        network_args = ["--subnet", args.subnet] if args.subnet else []
        docker("network", "create", *network_args, network)
        for index in range(1, args.runs + 1):
            order = (True, False) if index % 2 else (False, True)
            for verification in order:
                trial(args, network, verification, index)
    finally:
        # The daemon may create the network even when its client is interrupted.
        # The unique name is ours before creation, so cleanup must always be attempted.
        try:
            docker("network", "rm", network)
        except RuntimeError as error:
            if "No such network" not in str(error) and "not found" not in str(error):
                raise
    print(json.dumps(report(args)["medians"], indent=2))


if __name__ == "__main__":
    main()
