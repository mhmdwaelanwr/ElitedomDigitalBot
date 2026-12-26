import getpass
import http.client
import json
import os
from pathlib import Path
import re
import sys
import tempfile


def save(path, token):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if path.is_symlink():
        raise SystemExit("Refusing symlink")
    old = path.read_text() if path.exists() else "ADMIN_ID=0\nLIVE_CHANNEL=\n"
    lines = [s for s in old.splitlines() if not re.match(r'^\s*(?:export\s+)?BOT_TOKEN\s*=', s)]
    lines.append("BOT_TOKEN=" + token)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
        try:
            f.write("\n".join(lines) + "\n")
            f.flush()
            os.fsync(f.fileno())
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


if __name__ == "__main__":
    if not sys.stdin.isatty() or os.getuid() == 0:
        raise SystemExit("Run in your own terminal without sudo.")
    token = getpass.getpass("New BotFather token (hidden): ").strip()
    if not re.fullmatch(r"[0-9]+:[A-Za-z0-9_-]+", token):
        raise SystemExit("Invalid format. No changes.")
    try:
        conn = http.client.HTTPSConnection("api.telegram.org", timeout=15)
        conn.request("POST", "/bot" + token + "/getMe")
        result = json.load(conn.getresponse())
        conn.close()
        valid = result.get("ok") and result["result"]["username"].lower() == "elitedomdigitalbot"
    except Exception:
        raise SystemExit("Cannot verify with Telegram. No changes.") from None
    if not valid:
        raise SystemExit("Token rejected or wrong bot. No changes.")
    save(Path.home() / ".local/share/elitedom-digital/.env", token)
    print("Verified and saved @ElitedomDigitalBot", flush=True)
    os.execlp("bash", "bash", str(Path(__file__).with_name("start-linux.sh")))
