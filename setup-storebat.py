"""Configure StoreBat in the same private directory as start-linux.sh."""
import getpass
import os
from pathlib import Path
import re
import sys
import tempfile

if not sys.stdin.isatty() or os.getuid() == 0:
    raise SystemExit("Run as the laptop user in a terminal.")
path = Path.home() / ".local/share/elitedom-digital/.env"
if path.is_symlink() or not path.is_file():
    raise SystemExit("Run start-linux.sh first.")
key = getpass.getpass("New StoreBat reseller key (hidden): ").strip()
if not re.fullmatch(r"[A-Za-z0-9_.-]+", key):
    raise SystemExit("Invalid key format. No changes.")
lines = [line for line in path.read_text().splitlines()
         if not re.match(r"^\s*(?:export\s+)?STOREBAT_API_KEY\s*=", line)]
lines.append("STOREBAT_API_KEY=" + key)
with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as f:
    tmp = Path(f.name)
    try:
        f.write("\n".join(lines) + "\n")
        f.flush()
        os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)
print("Saved locally. Run the read-only check before starting.")
