---
name: vault-passkey
description: Approve an npm sign-in or npm publish, or sign in to another site, with a passkey stored in the Bitwarden vault, in headless Chrome, with no hardware key or phone. Use whenever npm prints "Authenticate your account at" or a web login URL, a publish or login waits on two-factor authentication, a site asks for a passkey or security key the vault holds, or on "/vault-passkey". The bw CLI stores passkeys but cannot answer a site's request for one; these scripts load the vault passkey into Chrome's virtual authenticator, which can.
targets:
  - '*'
---

# Vault passkey

Local scripts, run with a Python that has [Playwright](https://playwright.dev/python/) (`browser-python` below) and the installed Google Chrome.

## Unlock

The scripts read the vault through the [`bw` CLI](https://bitwarden.com/help/cli/), with the session key in `BW_SESSION`. `BITWARDENCLI_APPDATA_DIR` names the profile when the Mac holds more than one. Take the key from the system's keychain in the same line, and never put a master password or a session key in a command: its text shows in every process listing.

```bash
export BW_SESSION="$(security find-generic-password -s bw-session -w)"
```

## npm sign-in

When npm prints a URL to authenticate at (`npm login --auth-type=web`, or "Authenticate your account at" during a publish), run at once, because the URL expires within minutes:

```bash
cd <skill> && browser-python npm.py "<url>"
```

It signs in with the vault's npm password and passkey, prints `approved`, and exits. The npm command that printed the URL carries on by itself. It finds the vault item by the passkey's site and takes the npm username from the passkey. `--item <id>` and `--username <name>` override both.

## Another site

`passkey_page(passkey)` in `passkey_browser.py` yields a Playwright page whose Chrome answers WebAuthn with a vault passkey, and `find_login(<rp id>)` or `get_login(<item id>)` reads the passkey and login. Write the site's own steps against that page as a script beside `npm.py`.

## What it handles

| Site behavior | Handling |
|---|---|
| Automated Chrome is served a blocked page | An ordinary Chrome user agent, without the automation flag |
| WebAuthn rejects a signature counter that does not rise, and Bitwarden stores 0 | The counter starts at the current Unix time |
| Sites registered the synced passkey as backed up | Backup-eligible and backed-up flags set to match |
| Bitwarden stores credential ids as GUID text | Converted to their raw bytes |
| npm's publish approval arrives by client-side navigation with a stale challenge | The page is reloaded before the passkey step |
| A press before the page settles, or a stalled one, hangs on "Verifying..." | A pause before each press, and up to three reloads and presses |
| CLI sessions expire within minutes | Run `npm.py` right after the CLI prints its URL |

Tests: `cd <skill> && browser-python -m unittest test_passkey`
