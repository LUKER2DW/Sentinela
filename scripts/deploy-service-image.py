#!/usr/bin/env python3
"""Apply a verified image digest through the local Sentinela apps agent."""

import argparse
import json
import re
import sys
import time
from pathlib import Path
from urllib import error, parse, request


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Agent:
    def __init__(self, base, token, app, file):
        self.opener = request.build_opener(request.ProxyHandler({}), NoRedirect())
        self.base = f"{base}/v1/apps/{app}"
        self.file = "/files/text?" + parse.urlencode({"path": file})
        self.token = token

    def call(self, path="", method="GET", data=None):
        payload = None if data is None else json.dumps(data).encode()
        req = request.Request(
            self.base + path,
            payload,
            {"Authorization": "Bearer " + self.token, "Content-Type": "application/json"},
            method=method,
        )
        with self.opener.open(req, timeout=12) as response:
            return json.load(response)

    def write(self, revision, content):
        self.call(self.file, "PUT", {"kind": "text", "revision": revision, "content": content})

    def deploy(self):
        previous = self.call()["status"].get("job") or {}
        self.call("/deploy", "POST")
        for _ in range(90):
            state = self.call()
            job = state["status"].get("job") or {}
            if job.get("started") != previous.get("started"):
                if job.get("phase") == "done" and not state.get("needs_deploy"):
                    return
                if job.get("phase") == "failed":
                    raise RuntimeError("the services agent reported a failed deploy")
            time.sleep(2)
        raise RuntimeError("the deploy did not finish in time")

    def health(self, url, expected):
        for _ in range(30):
            try:
                with self.opener.open(url, timeout=3) as response:
                    if expected is None or json.load(response) == expected:
                        return
            except (OSError, ValueError):
                pass
            time.sleep(2)
        raise RuntimeError("the service did not pass its local health check")


def loopback(url):
    parsed = parse.urlsplit(url)
    if (
        parsed.scheme != "http"
        or parsed.hostname != "127.0.0.1"
        or not parsed.port
        or parsed.username is not None
        or parsed.fragment
    ):
        raise ValueError("use a loopback HTTP address with an explicit port")
    return url


def revised_compose(content, service, image):
    compose = json.loads(content)
    member = compose["services"][service]
    if (
        set(compose["services"]) != {service}
        or "include" in compose
        or "extends" in member
        or "build" in member
        or member.get("pull_policy") != "never"
    ):
        raise ValueError("automatic deploy needs one image-only service with pull_policy: never")
    old = member["image"]
    repo = r"[a-z0-9][a-z0-9./_\-]+"
    digest = r"@sha256:[0-9a-f]{64}"
    if not re.fullmatch(repo + digest, old) or not re.fullmatch(repo + digest, image):
        raise ValueError("both image references must be pinned by digest")
    if old.partition("@")[0] != image.partition("@")[0]:
        raise ValueError("the new digest must belong to the configured image repository")
    member["image"] = image
    return old, json.dumps(compose, indent=2) + "\n"


def apply(agent, service, file, image, health, expected):
    state = agent.call()
    if (
        not state.get("managed")
        or state.get("mode") != "compose"
        or (state.get("compose_file") or "compose.yaml") != file
        or state.get("dir")
        or state.get("desired") != "running"
        or state.get("needs_deploy")
        or state["status"]["state"] != "running"
    ):
        raise RuntimeError("the managed Compose service must be running with its latest settings")
    before = agent.call(agent.file)
    old, after = revised_compose(before["content"], service, image)
    agent.health(health, expected)
    if old == image:
        return

    agent.write(before["revision"], after)
    try:
        agent.deploy()
        agent.health(health, expected)
    except (OSError, ValueError, RuntimeError) as err:
        current = agent.call(agent.file)
        if current["content"] != after:
            raise RuntimeError("the operator changed the project during deploy; check it before restoring") from err
        agent.write(current["revision"], before["content"])
        agent.deploy()
        agent.health(health, expected)
        raise RuntimeError("the candidate failed; the previous image passed its health check") from err


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app")
    parser.add_argument("service")
    parser.add_argument("image")
    parser.add_argument("health")
    parser.add_argument("--file", default="compose.yaml")
    parser.add_argument("--agent", default="http://127.0.0.1:7091")
    parser.add_argument("--token-file", default="/data/apps-agent/token")
    parser.add_argument("--expect-json")
    args = parser.parse_args()
    try:
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}", args.app):
            raise ValueError("invalid app ID")
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*\.ya?ml", args.file):
            raise ValueError("use a Compose filename in the project's root")
        url = loopback(args.agent)
        if parse.urlsplit(url).path or parse.urlsplit(url).query:
            raise ValueError("the services agent address must end at the port")
        token = Path(args.token_file).read_text().strip()
        if not re.fullmatch(r"[0-9a-f]{64}", token):
            raise ValueError("invalid local agent token")
        expected = None if args.expect_json is None else json.loads(args.expect_json)
        agent = Agent(url, token, args.app, args.file)
        apply(agent, args.service, args.file, args.image, loopback(args.health), expected)
    except error.HTTPError as err:
        sys.exit(f"services agent or health check returned HTTP {err.code}")
    except (ValueError, KeyError, OSError, RuntimeError) as err:
        sys.exit(str(err))


if __name__ == "__main__":
    main()
