"""Run: cd ~/.claude/skills/vault-passkey && ~/.local/bin/browser-python -m unittest test_passkey"""
import base64
import unittest

from npm import start_url, username
from passkey_browser import cdp_credential, credential_id_to_b64

PASSKEY = {
    "credentialId": "00000002-0000-4000-8000-000000000000", "keyValue": "AQID", "rpId": "www.npmjs.com",
    "userHandle": "BAUG", "userName": "someone@example.com", "userDisplayName": "someone", "discoverable": "false",
}


def login(username_field="someone@example.com", **passkey):
    return {"id": "item", "name": "Npm", "username": username_field, "password": "pw", "passkey": {**PASSKEY, **passkey}}


class Credential(unittest.TestCase):
    def test_guid_id_becomes_its_16_bytes(self):
        self.assertEqual(base64.b64decode(credential_id_to_b64(PASSKEY["credentialId"])).hex(), "0123456789abcdef0123456789abcdef")

    def test_b64_prefixed_id_is_decoded_from_base64url(self):
        self.assertEqual(credential_id_to_b64("b64.-_8"), base64.b64encode(bytes([0xFB, 0xFF])).decode())

    def test_unrecognized_id_is_refused(self):
        with self.assertRaises(ValueError):
            credential_id_to_b64("not-an-id")

    def test_counter_starts_at_the_current_time(self):
        self.assertEqual(cdp_credential(PASSKEY, now=1_800_000_000)["signCount"], 1_800_000_000)

    def test_discoverable_passkeys_become_resident(self):
        self.assertTrue(cdp_credential({**PASSKEY, "discoverable": "true"})["isResidentCredential"])
        self.assertFalse(cdp_credential(PASSKEY)["isResidentCredential"])


class Npm(unittest.TestCase):
    def test_publish_url_goes_through_sign_in_and_login_url_is_kept(self):
        self.assertEqual(start_url("https://www.npmjs.com/auth/cli/abc"), "https://www.npmjs.com/login?next=/auth/cli/abc")
        url = "https://www.npmjs.com/login?next=/login/cli/abc"
        self.assertEqual(start_url(url), url)

    def test_url_outside_npm_is_refused(self):
        with self.assertRaises(SystemExit):
            start_url("https://example.com/auth/cli/abc")

    def test_username_skips_email_addresses(self):
        self.assertEqual(username(login()), "someone")
        self.assertEqual(username(login(userDisplayName=None, userName=None), "given"), "given")
        self.assertEqual(username(login("plainuser", userDisplayName="a@b.c", userName="c@d.e")), "plainuser")
        with self.assertRaises(SystemExit):
            username(login(userDisplayName="a@b.c", userName="c@d.e"))


if __name__ == "__main__":
    unittest.main()
