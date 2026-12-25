"""Offline checks for the actual review steps. Run with Python 3, PyYAML, Git and jq."""

import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

import yaml


config = Path(__file__).parent / "workflows/claude-review.yml"
workflow = yaml.load(config.read_text(), Loader=yaml.BaseLoader)
review = workflow["jobs"]["review"]
publish = workflow["jobs"]["publish"]
repo = "example/studio"
report = {"verdict": "Merge after fixes", "summary": "Check the change", "findings": [
    {"path": "screen.js", "line": 1, "priority": "Must fix", "detail": "Protect edits"}
]}


class Review(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        stub = self.root / "gh"
        stub.write_text("""#!/bin/bash
set -eu
case "$2" in
  repos/example/studio/pulls/42) echo "$STATE";;
  repos/example/studio/pulls/42/reviews)
    cat >> requests
    if [[ -n "${REJECT_INLINE:-}" && ! -f rejected ]]; then
      touch rejected
      echo "gh: Invalid line (HTTP 422)" >&2
      exit 1
    fi;;
  *) exit 2;;
esac
""")
        stub.chmod(0o700)
        self.state = {"state": "open", "draft": False, "base": {"sha": "a"*40},
                      "head": {"repo": {"full_name": repo}, "sha": "b"*40}}

    def step(self, step, success=True, **env):
        command = ["python3", "-c"] if step.get("shell") == "python" else ["bash", "-ec"]
        result = subprocess.run([*command, step["run"]], cwd=self.root, capture_output=True, text=True,
            env={"PATH": str(self.root) + os.pathsep + os.defpath, "HOME": str(self.root),
                 "GITHUB_REPOSITORY": repo, "PR": "42", "STATE": json.dumps(self.state),
                 "GITHUB_OUTPUT": "outputs", "EVENT_HEAD": "", "HEAD_SHA": "b"*40, "BASE_SHA": "a"*40,
                 "RESULT": json.dumps(report), **env})
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)

    def test_permissions(self):
        self.assertEqual(review["permissions"], {"contents": "read", "pull-requests": "read"})
        self.assertEqual(publish["permissions"], {"pull-requests": "write"})
        self.assertEqual(len(publish["steps"]), 1)
        self.assertNotIn("pull_request_target", workflow["on"])
        self.assertIn("workflow_dispatch", workflow["on"])
        self.assertIn("CLAUDE_REVIEW_ON_PUSH", review["if"])
        for step in review["steps"]:
            if "uses" in step:
                self.assertRegex(step["uses"], "@[0-9a-f]{40}$")

    def test_auth_and_missing_output(self):
        for oauth in ("true", "false"):
            for key in ("true", "false"):
                self.step(review["steps"][0], oauth != key, HAS_KEY=key, HAS_OAUTH=oauth)
        self.step(review["steps"][-1])
        for bad in ("", "{}", "null", '{"summary":"  "}'):
            self.step(review["steps"][-1], False, RESULT=bad)

    def test_snapshot(self):
        def git(*args):
            return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()
        git("init", "-q")
        git("config", "user.email", "test@example.invalid")
        git("config", "user.name", "Test")
        git("commit", "--allow-empty", "-qm", "base")
        self.state["base"]["sha"] = git("rev-parse", "HEAD")
        (self.root / ".claude").mkdir()
        (self.root / ".claude/settings.json").write_text("{}")
        (self.root / "screen.js").write_text("new code")
        (self.root / "link").symlink_to("screen.js")
        git("add", "screen.js", "link", ".claude")
        git("commit", "-qm", "change")
        self.state["head"]["sha"] = git("rev-parse", "HEAD")
        git("switch", "--detach", "-q", "HEAD^")
        snapshot = next(s for s in review["steps"] if s.get("id") == "snapshot")
        self.step(snapshot, False, PR="42/other")
        self.step(snapshot, False, EVENT_HEAD="c"*40)
        self.step(snapshot)
        self.assertIn("+new code", (self.root / "review.diff").read_text())
        self.assertEqual((self.root / "review-source/screen.js").read_text(), "new code")
        self.assertFalse((self.root / "review-source/link").is_symlink())
        self.assertFalse((self.root / "review-source/.claude").exists())
        self.assertFalse((self.root / "screen.js").exists())

    def test_refuse_changed_or_ineligible_pr(self):
        snapshot = next(s for s in review["steps"] if s.get("id") == "snapshot")
        for update in ({"state": "closed"}, {"draft": True},
                       {"head": {**self.state["head"], "repo": {"full_name": "other/repo"}}}):
            state = json.dumps({**self.state, **update})
            self.step(snapshot, False, STATE=state)
            self.step(publish["steps"][0], False, STATE=state)
        for changes in ({"BASE_SHA": "d"*40}, {"HEAD_SHA": "c"*40}, {"RESULT": ""},
                        {"RESULT": json.dumps({**report, "verdict": "Looks good to merge"})}):
            self.step(publish["steps"][0], False, **changes)
        self.assertFalse((self.root / "requests").exists())

    def test_advisory_only(self):
        self.step(publish["steps"][0], RESULT=json.dumps({**report, "summary": "Review @team"}))
        payload = json.loads((self.root / "requests").read_text())
        self.assertEqual(payload["event"], "COMMENT")
        self.assertEqual(payload["commit_id"], self.state["head"]["sha"])
        self.assertEqual(payload["comments"][0]["path"], "screen.js")
        self.assertNotIn("@team", payload["body"])

    def test_invalid_line_preserves_findings(self):
        self.step(publish["steps"][0], REJECT_INLINE="yes")
        data = (self.root / "requests").read_text()
        _, end = json.JSONDecoder().raw_decode(data)
        fallback = json.loads(data[end:])
        self.assertEqual(fallback["comments"], [])
        self.assertIn("screen.js L1", fallback["body"])


if __name__ == "__main__":
    unittest.main()
