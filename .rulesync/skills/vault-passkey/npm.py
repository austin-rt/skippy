"""Approve an npm CLI sign-in or publish with the vault's npm passkey.

Usage: ~/.local/bin/browser-python npm.py <url the npm CLI printed> [--item <vault item id>] [--username <npm username>]
"""
import argparse
import re
import sys
import time
from urllib.parse import urlparse

from passkey_browser import find_login, get_login, passkey_page

RP_ID = "www.npmjs.com"


def start_url(cli_url):
    """npm login prints a sign-in URL already; npm publish prints /auth/cli/<id>, which needs sign-in first."""
    url = urlparse(cli_url)
    if url.hostname != RP_ID:
        raise SystemExit(f"Not an npm URL: {cli_url}")
    return cli_url if url.path == "/login" else f"https://{RP_ID}/login?next={url.path}"


def username(login, override=None):
    """npm's form takes the username, never the email. The passkey's display name is the username."""
    for name in (override, login["passkey"].get("userDisplayName"), login["passkey"].get("userName"), login["username"]):
        if name and "@" not in name:
            return name
    raise SystemExit("No npm username in the vault item. Pass --username.")


def passkey_step(page, path):
    """Presses "Use security key" on the passkey page at path until npm accepts the signed answer.

    Returns True once npm answers the passkey POST with success. The page after that is not a
    reliable signal: npm sometimes shows "Route not found" after a successful approval.
    """
    accepted = []
    page.on("response", lambda r: accepted.append(r.ok) if r.request.method == "POST" and path in r.url else None)
    button = page.get_by_role("button", name="Use security key").first
    for attempt in range(3):
        if any(accepted) or path not in page.url:
            break
        if attempt:
            # npm sometimes stays on "Verifying..." after a press; a reload brings a fresh challenge.
            page.reload(wait_until="domcontentloaded")
        button.wait_for(state="visible", timeout=30000)
        try:
            page.wait_for_load_state("networkidle", timeout=15000)
        except Exception:
            pass
        # A press while the page is still loading its challenge hangs on "Verifying...".
        page.wait_for_timeout(5000)
        button.click()
        for _ in range(20):
            if any(accepted) or path not in page.url:
                break
            page.wait_for_timeout(1000)
    return any(accepted)


def approve(cli_url, login, name=None):
    with passkey_page(login["passkey"]) as page:
        page.goto(start_url(cli_url), wait_until="domcontentloaded")
        page.wait_for_selector("#login_username")
        page.click("#login_username"); page.keyboard.type(username(login, name), delay=30)
        page.click("#login_password"); page.keyboard.type(login["password"], delay=30)
        page.locator("button[type=submit]").first.click()
        page.wait_for_url(re.compile(r"/(login|escalate)/webauthn|/cli/"), timeout=45000)
        accepted = passkey_step(page, "/login/webauthn")
        if "/escalate/webauthn" in page.url:
            # Reached by client-side navigation that keeps the sign-in challenge; reload for a fresh one.
            page.reload(wait_until="domcontentloaded")
            accepted = passkey_step(page, "/escalate/webauthn")
        page.wait_for_timeout(2000)
        body = page.inner_text("body")
        if not accepted and "Authentication Successful" not in body:
            raise SystemExit(f"npm did not approve. Page: {page.url}\n{' '.join(body.split())[:400]}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("url")
    parser.add_argument("--item")
    parser.add_argument("--username")
    args = parser.parse_args()
    login = get_login(args.item) if args.item else find_login(RP_ID)
    if not login["password"]:
        sys.exit(f"Vault item {login['name']} has no password.")
    approve(args.url, login, args.username)
    print("approved")
