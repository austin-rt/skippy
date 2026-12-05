---
name: github-images
description: >-
  Host screenshots and screen recordings for a GitHub issue, pull request or
  comment in a secret gist and show them inline. Use whenever an issue, a pull
  request description or a comment carries a screenshot or a GIF, as the
  create-ticket skill and the Incremental execution rules (Agent self-test) ask, and on
  /github-images.
targets:
  - '*'
---
GitHub has no API that uploads an image to an issue or a pull request. A secret gist holds them instead, one gist per issue or pull request, and the body embeds each image from the gist's raw URL. A secret gist is unlisted, not private: anyone with its URL can read it, so every image shows fake data only.

1. Take the screenshots or GIFs with fake data only, as the `ui-testing` skill says, and check what each one shows for a real name, address or token. Name each file for what it shows, in lowercase kebab-case, such as `checkout-pay-button-under-keyboard.png`.
2. Make the gist with a README that names what it serves. The issue or pull request does not exist yet, since `create-ticket` files an issue complete in one call and a pull request opens after its checks, so name the repository and the topic or branch. `gh gist create` makes a secret gist unless given `--public`, prints its URL, and takes text files only:

   ```sh
   printf '# Screenshots for <owner>/<repo>, <topic or branch>\n\nMade-up data only.\n' > README.md
   gh gist create README.md --desc "<owner>/<repo> screenshots: <topic or branch>"
   ```

   The gist's id is the last part of the URL. A later image for the same issue or pull request goes into the same gist.
3. Clone it into the scratchpad over HTTPS, copy the images in, then commit and push: `git clone https://gist.github.com/<id>.git <dir>`, `git -C <dir> add .`, `git -C <dir> commit -m "<what they show>"`, `git -C <dir> push`. `gh auth setup-git` gives git the `gh` login for the push. `gh gist clone` follows `gh`'s git protocol, which is SSH on some Macs, where it can fail with "Host key verification failed".
4. Once the push is done, check that each image answers: `curl -s -o /dev/null -w '%{http_code}\n' https://gist.githubusercontent.com/<login>/<id>/raw/<file>` prints `200`. The login is the `gh` account's, `gh api user --jq .login`. A check before the push gets a 404 that the CDN keeps for a few minutes.
5. Embed each in the body or comment with markdown, its alt text saying what it shows: `![Pay button under the keyboard](https://gist.githubusercontent.com/<login>/<id>/raw/<file>)`.
6. Once the issue or pull request exists, name it in the gist's description: `gh api -X PATCH gists/<id> -f description="<owner>/<repo>#<n> screenshots"`. `gh gist edit --desc` stops on a gist with more than one file.
