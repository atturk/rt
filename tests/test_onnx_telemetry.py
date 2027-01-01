"""onnxruntime non deve mandare dati d'uso: la variabile c'è prima di ogni import di RT."""
import os
import subprocess
import sys


def test_importing_rt_disables_onnxruntime_telemetry():
    env = {k: v for k, v in os.environ.items() if k != "ORT_DISABLE_TELEMETRY"}
    out = subprocess.run([sys.executable, "-c", "import rt, os; print(os.environ.get('ORT_DISABLE_TELEMETRY'))"],
                         env=env, capture_output=True, text=True, check=True)
    assert out.stdout.strip() == "1"
