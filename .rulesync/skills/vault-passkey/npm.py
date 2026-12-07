"""Approve an npm CLI sign-in or publish with the vault's npm passkey.

Usage: npm.py <url printed by the npm CLI>
  npm login --auth-type=web  prints https://www.npmjs.com/login?next=/login/cli/<id>
  npm publish                prints https://www.npmjs.com/auth/cli/<id>
Start the CLI in tmux and run this at once: npm's CLI sessions expire within minutes.
"""
import sys
from urllib.parse import urlparse
from passkey_browser import passkey_page

NPM_ITEM = "00000001-0000-4000-8000-000000000000"  # vault item "Npm"
NPM_USERNAME = "ada"  # the item stores the email; npm's form takes only the username

url = sys.argv[1]
path = urlparse(url).path
start = url if path.startswith("/login") else f"https://www.npmjs.com/login?next={path}"

with passkey_page(NPM_ITEM) as (page, login):
    page.goto(start, wait_until="domcontentloaded")
    page.wait_for_selector("#login_username")
    page.click("#login_username"); page.keyboard.type(NPM_USERNAME, delay=30)
    page.click("#login_password"); page.keyboard.type(login["password"], delay=30)
    page.locator("button[type=submit]").first.click()
    page.wait_for_timeout(8000)
    # Timings below are the ones proven against npm on 2026-12-07; a click before the page settles hangs on "Verifying...".
    for _ in range(20):
        if "/login/webauthn" not in page.url:
            break
        page.wait_for_timeout(1000)
    if "/login/webauthn" in page.url:
        page.get_by_role("button", name="Use security key").first.click()
        page.wait_for_timeout(12000)
    if "/escalate/webauthn" in page.url:
        # Reached by client-side navigation with the sign-in challenge; reload for a fresh one.
        page.goto(page.url, wait_until="domcontentloaded"); page.wait_for_timeout(3000)
        page.get_by_role("button", name="Use security key").first.click()
        for _ in range(40):
            if "escalate" not in page.url:
                break
            page.wait_for_timeout(1000)
    body = page.inner_text("body")
    ok = "Authentication Successful" in body
    print("approved" if ok else f"not approved: {page.url}\n{body[:400]}")
    sys.exit(0 if ok else 1)
