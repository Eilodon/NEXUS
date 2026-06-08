import subprocess
import os
import sys

def test_export_runs():
    script_path = os.path.join(os.path.dirname(__file__), "export_openapi.py")
    res = subprocess.run([sys.executable, script_path], capture_output=True)
    assert res.returncode == 0
    assert b"openapi" in res.stdout
