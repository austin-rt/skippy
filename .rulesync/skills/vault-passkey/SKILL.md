---
name: vault-passkey
description: Sign in to a site, or approve a CLI sign-in or publish, with a passkey stored in the Bitwarden vault, in headless Chrome. Use whenever a step asks for a passkey or security key the vault holds, including npm login, npm publish approval and any "Use security key" or "Sign in with a passkey" prompt, and on "/vault-passkey". The bw CLI stores passkeys but cannot answer a site's request for one; this loads the vault passkey into Chrome's virtual authenticator, which can.
---

# Vault passkey in headless Chrome

## Unlock

The vault is the `~/.config/bitwarden-cli-personal` profile. When `bw status` says locked, unlock with the master password the user gave and keep the session key in the scratchpad, never in the chat:

```bash
export BITWARDENCLI_APPDATA_DIR=~/.config/bitwarden-cli-personal
BW_PW='<master password>' bw unlock --passwordenv BW_PW --raw > "$SCRATCH/.bws"
export BW_SESSION=$(cat "$SCRATCH/.bws")
```

Lock it again (`bw lock`) and delete the key file when the task is done.

## npm

npm user `ada`, vault item "Npm". The CLI prints a URL and waits a few minutes at most, so start it in tmux and approve at once:

```bash
tmux new-session -d -s npm-auth -c <package dir> 'npm publish --access public; echo EXIT=$?; sleep 300'
URL=$(tmux capture-pane -p -t npm-auth | grep -o 'https://www.npmjs.com/[^ ]*cli/[a-z0-9-]*')
cd ~/.claude/skills/vault-passkey && BW_SESSION=$BW_SESSION ~/.local/bin/camoufox-python npm.py "$URL"
```

The same works for `npm login --auth-type=web`. `npm.py` prints `approved`, and the tmux pane then shows the CLI finishing.

## Another site

Import `passkey_page(<vault item id>)` from `passkey_browser.py`. It yields a Playwright page whose Chrome answers WebAuthn with the item's passkey, plus the item's login. Write the site's own steps against that page, then add them here as a script beside `npm.py`.

## What it handles

| Behavior | Handling |
|---|---|
| Sign-in pages block automated Chrome | A normal Chrome user agent and no automation flag |
| WebAuthn rejects a signature counter that does not rise, and Bitwarden stores 0 | The counter starts at the current Unix time |
| Bitwarden passkeys are synced, so the site registered them as backed up | Backup-eligible and backed-up flags set to match |
| Bitwarden stores credential ids as GUID text | Converted to their 16 raw bytes |
| npm's publish approval page arrives by client-side navigation with the sign-in challenge | The page is reloaded before "Use security key" |
| CLI sign-in sessions expire within minutes | Run the script right after the CLI prints its URL |
