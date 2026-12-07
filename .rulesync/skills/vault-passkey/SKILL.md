---
name: vault-passkey
description: Approve an npm sign-in or npm publish with a passkey stored in the user's Bitwarden vault, in headless Chrome, with no hardware key or phone. Use whenever npm prints "Authenticate your account at" or a web login URL, a publish or login waits on two-factor authentication, or the user says "/vault-passkey". The Bitwarden CLI stores passkeys but cannot answer a site's request for one; this loads the vault passkey into Chrome's virtual authenticator, which can.
---

# Vault passkey

`npx vault-passkey` signs in to npm with the login and passkey in the user's Bitwarden vault, and approves the CLI request that printed the URL.

## Needs

- The Bitwarden CLI (`bw`), signed in and unlocked, with `BW_SESSION` set. When `bw status` says locked, ask the user to unlock it or for what they want used to unlock it. Never print the session key or the password.
- Google Chrome installed.
- A vault item with the npm password and an npm passkey. It is found by the passkey's site, `www.npmjs.com`. Pass `--item <id>` when several items match.

## Approve an npm publish or login

npm's CLI waits only a few minutes, so start it in the background and approve straight away:

```bash
tmux new-session -d -s npm-auth -c <package folder> 'npm publish; echo EXIT=$?; sleep 300'
URL=$(tmux capture-pane -p -t npm-auth | grep -o 'https://www.npmjs.com/[^ ]*cli/[a-z0-9-]*')
npx -y vault-passkey npm "$URL"
tmux capture-pane -p -t npm-auth | tail -3
```

The same works for `npm login --auth-type=web`. The command prints `approved` and exits 0, and the CLI finishes on its own. Pass `--username <name>` when the vault item and passkey hold only an email address, because npm's sign-in form takes the username.

## Other sites

`openPasskeyBrowser(passkey)` and `getLogin(itemId)` from the package give a Playwright page whose Chrome answers WebAuthn with a vault passkey. Write the site's own sign-in steps against that page.
