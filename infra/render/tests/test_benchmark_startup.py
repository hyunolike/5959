import importlib.util
import json
import subprocess
import threading
import time
import unittest
from unittest.mock import patch
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


spec = importlib.util.spec_from_file_location(
    "benchmark_startup", Path(__file__).parents[1] / "scripts" / "benchmark-startup.py"
)
benchmark = importlib.util.module_from_spec(spec)
spec.loader.exec_module(benchmark)


class BenchmarkTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                status, body = {
                    "/up": (200, '{"status":"UP"}'),
                    "/down": (200, '{"status":"DOWN"}'),
                    "/bad": (200, "not json"),
                    "/array": (200, "[]"),
                    "/feed": (200, '{"success":true,"data":{"items":[]}}'),
                    "/failed-feed": (200, '{"success":false}'),
                    "/bad-feed": (200, '{"success":true,"data":{}}'),
                    "/error": (503, '{"status":"DOWN"}'),
                    "/created": (201, '{"status":"UP"}'),
                    "/created-feed": (201, '{"success":true,"data":{"items":[]}}'),
                }[self.path]
                self.send_response(status)
                self.end_headers()
                self.wfile.write(body.encode())

            def log_message(self, *_):
                pass

        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=2)

    def test_start_ac2_accepts_only_up_and_a_successful_feed(self):
        benchmark.wait_for_liveness(self.base + "/up", time.monotonic() + 1, lambda: True)
        benchmark.check_feed(self.base + "/feed", 1)

    def test_start_ac2_rejects_bad_feed_envelopes(self):
        for path in ("/failed-feed", "/bad-feed", "/array"):
            with self.subTest(path=path), self.assertRaises(RuntimeError):
                benchmark.check_feed(self.base + path, 1)
        with self.assertRaises(json.JSONDecodeError):
            benchmark.check_feed(self.base + "/bad", 1)

    def test_start_ac3_non_up_or_malformed_health_times_out(self):
        for path in ("/down", "/bad", "/array", "/error"):
            with self.subTest(path=path), self.assertRaises(TimeoutError):
                benchmark.wait_for_liveness(self.base + path, time.monotonic() + 0.05, lambda: True)

    def test_start_ac3_detects_a_container_that_exits_during_startup(self):
        with self.assertRaisesRegex(RuntimeError, "container exited"):
            benchmark.wait_for_liveness(self.base + "/up", time.monotonic() + 1, lambda: False)

    def test_start_ac3_no_successful_sample_means_no_median(self):
        class Args:
            image, cpus, runs = "local", 1, 1
            require_aot = False
            results = [{"status": "failed", "verification": True}]

        self.assertEqual(benchmark.report(Args())["medians"], {})

    def test_start_ac2_rejects_non_200_even_with_a_successful_body(self):
        with self.assertRaises(RuntimeError):
            benchmark.check_feed(self.base + "/created-feed", 1)
        with self.assertRaises(TimeoutError):
            benchmark.wait_for_liveness(self.base + "/created", time.monotonic() + 0.05, lambda: True)

    def test_start_ac4_interrupted_network_creation_still_attempts_cleanup(self):
        calls = []

        def interrupted_docker(*args, **_):
            calls.append(args)
            if args[:2] == ("image", "inspect"):
                return "sha256:local"
            if args[:2] == ("network", "create"):
                raise KeyboardInterrupt("network created, client interrupted")
            return ""

        argv = ["benchmark", "--image", "local", "--output", "/tmp/ogu-benchmark-test/result.json"]
        with patch("sys.argv", argv), patch.object(benchmark, "docker", interrupted_docker), \
                patch.object(benchmark.signal, "signal"), patch.object(Path, "mkdir"):
            with self.assertRaises(KeyboardInterrupt):
                benchmark.main()
        self.assertTrue(any(call[:2] == ("network", "rm") for call in calls), calls)

    def test_start_ac3_preserves_jvm_errors_written_to_stderr(self):
        result = subprocess.CompletedProcess([], 0, stdout="app log\n", stderr="JVM startup error\n")
        with patch.object(benchmark.subprocess, "run", return_value=result):
            logs = benchmark.docker("logs", "local", with_stderr=True)
        self.assertIn("app log", logs)
        self.assertIn("JVM startup error", logs)


if __name__ == "__main__":
    unittest.main()
