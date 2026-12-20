#!/usr/bin/env python3
"""Poartă de aprobare pentru acțiuni externe (human-gate).

Agentul poate doar cere și aștepta. Decizia se ia de om, din biroul
privat human-gate. Timeout = refuz. Tokenul biroului nu se tipărește
niciodată de acest script.
"""
import argparse, hashlib, os, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).parent
VENV_BIN = Path.home() / "workspace/tools/runnable-test-venv/bin"
HUMANGATE = VENV_BIN / "humangate"
DATA_DIR = HERE / "gate-data"
LOG = HERE / "gate.log"
PID = HERE / "gate.pid"
PORT = 18766
SERVER = f"http://127.0.0.1:{PORT}"


def serve_start():
    if PID.exists():
        try:
            os.kill(int(PID.read_text()), 0)
            print("poarta rulează deja")
            return 0
        except (ProcessLookupError, ValueError):
            pass
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with open(LOG, "a") as log:
        proc = subprocess.Popen(
            [str(HUMANGATE), "serve", "--port", str(PORT), "--data-dir", str(DATA_DIR)],
            stdout=log, stderr=log, start_new_session=True,
        )
    PID.write_text(str(proc.pid))
    time.sleep(1.5)
    print(f"poarta pornită pe {SERVER} (linkul privat e în gate.log, doar pentru Lord)")
    return 0


def request_message(to: str, text: str, timeout: int) -> int:
    digest = hashlib.sha256(text.encode()).hexdigest()
    detail = f"Destinatar: {to}\nSHA256 text: {digest}\n\nText exact:\n{text}"
    result = subprocess.run(
        [str(HUMANGATE), "request", "--server", SERVER,
         "--title", f"Mesaj extern către {to}", "--detail", detail,
         "--risk", "high", "--agent", "Ego", "--timeout", str(timeout)],
        capture_output=True, text=True,
    )
    out = (result.stdout + result.stderr).strip()
    # Nu tipărim niciodată tokenul biroului, dacă apare cumva în output.
    print("\n".join(l for l in out.splitlines() if "desk/" not in l))
    return result.returncode


def audit_verify() -> int:
    result = subprocess.run(
        [str(HUMANGATE), "audit-verify", "--data-dir", str(DATA_DIR)],
        capture_output=True, text=True,
    )
    print((result.stdout + result.stderr).strip())
    return result.returncode


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("serve-start")
    r = sub.add_parser("request-message")
    r.add_argument("--to", required=True)
    r.add_argument("--text", required=True)
    r.add_argument("--timeout", type=int, default=300)
    sub.add_parser("audit-verify")
    args = ap.parse_args()
    if args.cmd == "serve-start":
        sys.exit(serve_start())
    if args.cmd == "request-message":
        sys.exit(request_message(args.to, args.text, args.timeout))
    sys.exit(audit_verify())
