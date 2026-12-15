"""Regression checks for the host-side, opt-in image updater."""

import json
import unittest

updater = __import__("deploy-service-image")
REPO = "ghcr.io/example/service"
OLD = REPO + "@sha256:" + "a" * 64
NEW = REPO + "@sha256:" + "b" * 64
HEALTH = "http://127.0.0.1:20000/health"


class Agent:
    file = "/file"

    def __init__(self):
        self.content = json.dumps({"services": {"app": {"image": OLD, "pull_policy": "never"}}})
        self.revision = 1
        self.deployed = []

    def call(self, path=""):
        if path == self.file:
            return {"content": self.content, "revision": self.revision}
        return {"managed": True, "mode": "compose", "desired": "running", "status": {"state": "running"}}

    def write(self, revision, content):
        if revision != self.revision:
            raise RuntimeError("concurrent edit")
        self.content = content
        self.revision += 1

    def deploy(self):
        self.deployed.append(json.loads(self.content)["services"]["app"]["image"])

    def health(self, url, expected):
        if self.deployed == [NEW]:
            raise RuntimeError("health check failed")


class UpdateTest(unittest.TestCase):
    def test_previous_digest_is_redeployed_after_a_failed_health_check(self):
        agent = Agent()
        original = agent.content
        with self.assertRaisesRegex(RuntimeError, "previous image passed"):
            updater.apply(agent, "app", "compose.yaml", NEW, HEALTH, None)
        self.assertEqual(agent.content, original)
        self.assertEqual(agent.deployed, [NEW, OLD])

    def test_same_digest_does_not_write_or_redeploy(self):
        agent = Agent()
        updater.apply(agent, "app", "compose.yaml", OLD, HEALTH, None)
        self.assertEqual(agent.revision, 1)
        self.assertEqual(agent.deployed, [])

    def test_image_changes_cannot_select_a_build_or_another_repository(self):
        compose = {"services": {"app": {"image": OLD, "pull_policy": "never", "build": "."}}}
        with self.assertRaisesRegex(ValueError, "image-only"):
            updater.revised_compose(json.dumps(compose), "app", NEW)
        del compose["services"]["app"]["build"]
        with self.assertRaisesRegex(ValueError, "configured image repository"):
            updater.revised_compose(json.dumps(compose), "app", "ghcr.io/other/app@" + NEW.split("@")[1])


if __name__ == "__main__":
    unittest.main()
