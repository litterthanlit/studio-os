"""Offline checks for the actual review steps. Run with Python 3, PyYAML, Git and jq."""

import json
import os
from pathlib import Path
import re
import shlex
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
    {"path": "screen.js", "anchor": "A1R1", "priority": "Must fix", "detail": "Protect edits"}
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
                 "ANCHORS": '[["screen.js",1,1]]', "RESULT": json.dumps(report), **env})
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

    def init_repo(self):
        def git(*args):
            return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()
        git("init", "-q")
        git("config", "user.email", "test@example.invalid")
        git("config", "user.name", "Test")
        return git

    def test_snapshot(self):
        git = self.init_repo()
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
        claude = next(s for s in review["steps"] if s.get("id") == "claude")
        flags = shlex.split(claude["with"]["claude_args"])
        schema = json.loads(flags[flags.index("--json-schema") + 1])
        self.assertIn("anchor", schema["properties"]["findings"]["items"]["required"])
        self.assertEqual(publish["steps"][0]["env"]["ANCHORS"], "${{ needs.review.outputs.anchors }}")
        self.assertEqual(review["outputs"]["anchors"], "${{ steps.snapshot.outputs.anchors }}")
        self.step(publish["steps"][0], RESULT=json.dumps({**report, "summary": "Review @team"}))
        payload = json.loads((self.root / "requests").read_text())
        self.assertEqual(payload["event"], "COMMENT")
        self.assertEqual(payload["commit_id"], self.state["head"]["sha"])
        self.assertEqual(payload["comments"][0]["path"], "screen.js")
        self.assertEqual(payload["comments"][0]["line"], 1)
        self.assertNotIn("@team", payload["body"])

    def test_diff_rows_are_not_file_lines(self):
        git = self.init_repo()
        file = self.root / "screen view.js"
        lines = [f"source {i}\n" for i in range(1, 41)]
        file.write_text("".join(lines))
        git("add", file.name)
        git("commit", "-qm", "base")
        self.state["base"]["sha"] = git("rev-parse", "HEAD")
        (self.root / "a.js").write_text("padding\n" * 300)
        file.write_text("".join(lines[:1] + ["replacement\n"] + lines[3:34]
                                + ["++ b/pretend.js\n", "last addition"]))
        git("add", file.name, "a.js")
        git("commit", "-qm", "changed")
        self.state["head"]["sha"] = git("rev-parse", "HEAD")
        self.step(next(s for s in review["steps"] if s.get("id") == "snapshot"))
        outputs = dict(row.split("=", 1) for row in (self.root / "outputs").read_text().splitlines())
        diff = (self.root / "review.diff").read_text()
        findings = []
        for value in ("replacement", "++ b/pretend.js", "last addition"):
            marker = re.search(r"^\[(A\d+R\d+)\] \+" + re.escape(value) + "$", diff, re.M)
            self.assertIsNotNone(marker)
            findings.append({**report["findings"][0], "anchor": marker[1], "path": file.name})
        self.step(publish["steps"][0], HEAD_SHA=outputs["head"], BASE_SHA=outputs["base"],
                  ANCHORS=outputs["anchors"], RESULT=json.dumps({**report, "findings": findings}))
        payload = json.loads((self.root / "requests").read_text())
        self.assertEqual([c["line"] for c in payload["comments"]], [2, 34, 35])
        self.assertTrue(all(c["path"] == file.name and c["side"] == "RIGHT" for c in payload["comments"]))

    def test_unmatched_findings_stay_in_summary_without_guessing(self):
        findings = [*report["findings"]]
        for anchor in ("", "377", "A1R321", "A0R1", "A2R1"):
            findings.append({**findings[0], "anchor": anchor, "detail": "Unplaced", "line": 377})
        self.step(publish["steps"][0], ANCHORS='[["screen.js",1,1],["other.js",1,1]]',
                  RESULT=json.dumps({**report, "findings": findings}))
        payload = json.loads((self.root / "requests").read_text())
        self.assertEqual(len(payload["comments"]), 1)
        self.assertEqual(payload["body"].count("Unplaced"), 5)
        self.assertNotRegex(payload["body"], "321|377")

    def test_missing_map_keeps_all_findings_within_review_limit(self):
        findings = [{**report["findings"][0], "detail": f"Finding {i} " + "*"*1300} for i in range(30)]
        self.step(publish["steps"][0], ANCHORS="", RESULT=json.dumps({**report, "findings": findings}))
        payload = json.loads((self.root / "requests").read_text())
        self.assertEqual(payload["comments"], [])
        self.assertEqual(payload["body"].count("Finding "), 30)
        self.assertLess(len(payload["body"]), 65536)
        self.assertEqual(payload["body"].count("…"), 30)
        self.assertNotIn("\\…", payload["body"])

    def test_general_findings_do_not_block_inline_comments(self):
        findings = [*report["findings"]]
        general = {"priority": "Should fix", "detail": "General issue @team", "anchor": ""}
        findings.extend([dict(general, path=""), dict(general, path=" \t "), dict(general, anchor="A1R1")])
        self.step(publish["steps"][0], RESULT=json.dumps({**report, "findings": findings}))
        payload = json.loads((self.root / "requests").read_text())
        self.assertEqual(payload["body"].count("- General — **Should fix** — General issue ＠team"), 3)
        self.assertIn(report["summary"], payload["body"])
        self.assertEqual(len(payload["comments"]), 1)
        self.assertEqual(payload["comments"][0]["path"], "screen.js")

    def test_long_inline_detail_survives_until_summary_fallback(self):
        detail = "x" * 1400 + " Keep this *fix* for @team"
        findings = [dict(report["findings"][0], detail=detail)]
        self.step(publish["steps"][0], REJECT_INLINE="yes", RESULT=json.dumps({**report, "findings": findings}))
        data = (self.root / "requests").read_text()
        inline, end = json.JSONDecoder().raw_decode(data)
        self.assertEqual(inline["comments"][0]["body"], "**Must fix** — " + "x" * 1400 + r" Keep this \*fix\* for ＠team")
        fallback = json.loads(data[end:])
        self.assertIn("screen.js L1", fallback["body"])
        self.assertTrue(fallback["body"].endswith("…"))
        self.assertNotIn("Keep this", fallback["body"])

    def test_inline_size_limit_preserves_markdown_escapes(self):
        findings = [dict(report["findings"][0], detail="x" + "*" * 33000)]
        self.step(publish["steps"][0], RESULT=json.dumps({**report, "findings": findings}))
        comment = json.loads((self.root / "requests").read_text())["comments"][0]["body"]
        self.assertIn(len(comment), (65535, 65536))
        self.assertTrue(comment.endswith(r"\*…"))

    def test_invalid_line_preserves_findings(self):
        self.step(publish["steps"][0], REJECT_INLINE="yes")
        data = (self.root / "requests").read_text()
        _, end = json.JSONDecoder().raw_decode(data)
        fallback = json.loads(data[end:])
        self.assertEqual(fallback["comments"], [])
        self.assertIn("screen.js L1", fallback["body"])


if __name__ == "__main__":
    unittest.main()
