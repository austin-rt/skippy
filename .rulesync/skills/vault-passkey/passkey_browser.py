"""Headless Chrome that answers WebAuthn with a passkey from the Bitwarden vault.

The bw CLI stores passkeys but cannot answer a site's request for one. Chrome's virtual
authenticator (DevTools WebAuthn domain) can, once the vault passkey is loaded into it.
Run with ~/.local/bin/browser-python, which has Playwright. Needs bw unlocked with BW_SESSION set.
"""
import base64
import json
import os
import subprocess
import time
from contextlib import contextmanager

BW_ENV = {"BITWARDENCLI_APPDATA_DIR": os.path.expanduser("~/.config/bitwarden-cli-personal")}
# Sign-in pages serve automated Chrome a blocked page without an ordinary user agent.
USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"


def bw(*args):
    env = {**BW_ENV, **os.environ}
    out = subprocess.run(["bw", *args], capture_output=True, text=True, env=env)
    if out.returncode:
        raise SystemExit(f"bw {args[0]} failed: {out.stderr.strip()[:200]}. Is the vault unlocked with BW_SESSION set?")
    return json.loads(out.stdout)


def _login(item, rp_id=None):
    passkeys = [p for p in (item.get("login") or {}).get("fido2Credentials") or [] if not rp_id or p["rpId"] == rp_id]
    if not passkeys:
        return None
    login = item["login"]
    return {"id": item["id"], "name": item["name"], "username": login.get("username"), "password": login.get("password"), "passkey": passkeys[0]}


def get_login(item_id):
    login = _login(bw("get", "item", item_id))
    if not login:
        raise SystemExit(f"Vault item {item_id} has no passkey.")
    return login


def find_login(rp_id):
    """The one vault item holding a passkey for rp_id."""
    matches = [l for l in (_login(i, rp_id) for i in bw("list", "items", "--url", f"https://{rp_id}")) if l]
    if not matches:
        raise SystemExit(f"No vault item has a passkey for {rp_id}.")
    if len(matches) > 1:
        raise SystemExit(f"Several vault items have a passkey for {rp_id}: {', '.join(m['name'] + ' (' + m['id'] + ')' for m in matches)}. Pass --item.")
    return matches[0]


def b64url_to_b64(value):
    return base64.b64encode(base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))).decode()


def credential_id_to_b64(raw):
    """Bitwarden stores 16-byte ids as GUID text and others as "b64.<base64url>"."""
    if raw.startswith("b64."):
        return b64url_to_b64(raw[4:])
    hexed = raw.replace("-", "")
    if len(hexed) != 32 or any(c not in "0123456789abcdefABCDEF" for c in hexed):
        raise ValueError(f"Unrecognized credential id format: {raw[:12]}…")
    return base64.b64encode(bytes.fromhex(hexed)).decode()


def cdp_credential(passkey, now=None):
    return {
        "credentialId": credential_id_to_b64(passkey["credentialId"]),
        "isResidentCredential": passkey.get("discoverable") == "true",
        "rpId": passkey["rpId"],
        "privateKey": b64url_to_b64(passkey["keyValue"]),
        "userHandle": b64url_to_b64(passkey["userHandle"]),
        # WebAuthn rejects a counter that does not rise, and Bitwarden always stores 0.
        "signCount": int(now if now is not None else time.time()),
        # Bitwarden passkeys sync, so sites registered them as backup eligible and backed up.
        "backupEligibility": True,
        "backupState": True,
    }


@contextmanager
def passkey_page(passkey):
    """A Playwright page in headless Chrome whose WebAuthn requests are answered with passkey."""
    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=True, args=["--disable-blink-features=AutomationControlled"])
        ctx = browser.new_context(user_agent=USER_AGENT)
        page = ctx.new_page()
        cdp = ctx.new_cdp_session(page)
        cdp.send("WebAuthn.enable")
        auth = cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {
            "protocol": "ctap2", "transport": "usb", "hasResidentKey": True, "hasUserVerification": True,
            "isUserVerified": True, "automaticPresenceSimulation": True,
            "defaultBackupEligibility": True, "defaultBackupState": True}})["authenticatorId"]
        cdp.send("WebAuthn.addCredential", {"authenticatorId": auth, "credential": cdp_credential(passkey)})
        try:
            yield page
        finally:
            browser.close()
