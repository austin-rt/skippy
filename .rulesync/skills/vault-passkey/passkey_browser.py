"""Headless Chrome that answers WebAuthn with a passkey from the Bitwarden vault.

The bw CLI stores passkeys but cannot answer a site's WebAuthn request. Chrome's virtual
authenticator (CDP WebAuthn domain) can, once the vault credential is loaded into it.
Run with ~/.local/bin/camoufox-python, which has Playwright. Needs BW_SESSION set.
"""
import base64, json, os, subprocess, time, uuid
from contextlib import contextmanager
from playwright.sync_api import sync_playwright

BW_ENV = {"BITWARDENCLI_APPDATA_DIR": os.path.expanduser("~/.config/bitwarden-cli-personal")}
# Sign-in pages serve automated Chrome a blocked page without a normal user agent.
USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"


def vault_item(item_id):
    out = subprocess.run(["bw", "get", "item", item_id], capture_output=True, text=True, env={**os.environ, **BW_ENV})
    if out.returncode:
        raise SystemExit(f"bw get item failed: {out.stderr.strip()[:200]} (is BW_SESSION set and the vault unlocked?)")
    return json.loads(out.stdout)


def _b64(b64url):
    return base64.b64encode(base64.urlsafe_b64decode(b64url + "=" * (-len(b64url) % 4))).decode()


def _credential_id(raw):
    # Bitwarden stores 16-byte ids as GUID text and others as "b64.<base64url>".
    if raw.startswith("b64."):
        return _b64(raw[4:])
    return base64.b64encode(uuid.UUID(raw).bytes).decode()


@contextmanager
def passkey_page(item_id):
    """Yields (page, login) with the item's first passkey loaded into a virtual authenticator."""
    item = vault_item(item_id)
    login = item["login"]
    pk = login["fido2Credentials"][0]
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=True, args=["--disable-blink-features=AutomationControlled"])
        ctx = browser.new_context(user_agent=USER_AGENT)
        page = ctx.new_page()
        cdp = ctx.new_cdp_session(page)
        cdp.send("WebAuthn.enable")
        auth = cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {
            "protocol": "ctap2", "transport": "usb", "hasResidentKey": True, "hasUserVerification": True,
            "isUserVerified": True, "automaticPresenceSimulation": True,
            # Bitwarden passkeys are synced, so they carry backup-eligible and backed-up flags.
            "defaultBackupEligibility": True, "defaultBackupState": True}})["authenticatorId"]
        cdp.send("WebAuthn.addCredential", {"authenticatorId": auth, "credential": {
            "credentialId": _credential_id(pk["credentialId"]),
            "isResidentCredential": pk.get("discoverable") == "true",
            "rpId": pk["rpId"],
            "privateKey": _b64(pk["keyValue"]),
            "userHandle": _b64(pk["userHandle"]),
            # WebAuthn rejects a counter that does not rise; Bitwarden keeps it at 0, so use the clock.
            "signCount": int(time.time()),
            "backupEligibility": True, "backupState": True}})
        try:
            yield page, login
        finally:
            browser.close()
