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
plan = workflow["jobs"]["plan"]
review = workflow["jobs"]["review"]
collect = workflow["jobs"]["collect"]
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
        self.assertEqual(plan["permissions"], review["permissions"])
        self.assertEqual(collect["permissions"], {})
        self.assertEqual(review["strategy"]["fail-fast"], "false")
        self.assertEqual(review["strategy"]["max-parallel"], "3")
        self.assertNotIn("pull_request_target", workflow["on"])
        self.assertIn("workflow_dispatch", workflow["on"])
        self.assertIn("CLAUDE_REVIEW_ON_PUSH", plan["if"])
        for step in plan["steps"] + review["steps"] + collect["steps"]:
            if "uses" in step:
                self.assertRegex(step["uses"], "@[0-9a-f]{40}$")

    def test_skipped_events_cannot_cancel_active_reviews(self):
        group = " ".join(workflow["concurrency"]["group"].split())
        eligibility = " ".join(plan["if"].split())
        self.assertIn("github.ref == 'refs/heads/main'", eligibility)
        self.assertEqual(group, "${{ (" + eligibility + ") "
                         "&& format('claude-review-{0}', inputs.pr_number || github.event.pull_request.number) "
                         "|| format('claude-skipped-{0}', github.run_id) }}")

    def test_auth_and_missing_output(self):
        for oauth in ("true", "false"):
            for key in ("true", "false"):
                self.step(plan["steps"][0], oauth != key, HAS_KEY=key, HAS_OAUTH=oauth)
        report_step = next(s for s in review["steps"] if s.get("id") == "report")
        self.step(report_step, DIGEST="abc", ID="1")
        for bad in ("", "{}", "null", '{"summary":"  "}'):
            self.step(report_step, False, RESULT=bad, DIGEST="abc", ID="1")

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
        self.step(next(s for s in review["steps"] if s.get("id") == "context"),
                  HEAD_SHA=self.state["head"]["sha"])
        self.assertIn("+new code", (self.root / "review.diff").read_text())
        self.assertEqual((self.root / "review-source/screen.js").read_text(), "new code")
        self.assertFalse((self.root / "review-source/link").is_symlink())
        self.assertFalse((self.root / "review-source/.claude").exists())
        self.assertFalse((self.root / "screen.js").exists())

    def run_step(self, job, name, success=True, **env):
        self.step(next(s for s in job["steps"] if s.get("id") == name), success, **env)

    def output(self, key):
        data = (self.root / "outputs").read_text()
        return json.loads(dict(line.split("=", 1) for line in data.splitlines())[key])

    def split(self, diff):
        (self.root / "review.diff").write_bytes(diff)
        self.run_step(plan, "split")
        return self.output("matrix")

    def isolate(self, scope, success=True, **extra):
        env = dict(SCOPE=json.dumps(scope), EXPECTED_HEAD="b"*40, EXPECTED_BASE="a"*40)
        self.run_step(review, "isolate", success, **{**env, **extra})
        return (self.root / "review.diff").read_bytes()

    def test_single_scope_and_changed_input(self):
        diff = b"diff --git a/a b/a\n+A\n"
        scopes = self.split(diff)
        self.assertEqual(len(scopes), 1)
        self.assertEqual(self.isolate(scopes[0]), diff)
        self.isolate(scopes[0], False, HEAD_SHA="c"*40)
        self.isolate(scopes[0], False, BASE_SHA="c"*40)
        (self.root / "review.diff").write_bytes(diff + b"+unplanned\n")
        self.isolate(scopes[0], False)

    def test_every_file_once_no_untrusted_matrix_labels(self):
        # Include a large single topic, deletions, renames, spaces and an unknown area.
        files = [f"diff --git a/app/cloud/{i} b/app/cloud/{i}\n[A{i+1}R1] +row\n".encode() for i in range(45)]
        files += [b"diff --git a/unknown @team b/unknown @team\n--- a/unknown @team\n+++ /dev/null\n-old\n",
                  b"diff --git a/old b/new\nrename from old\nrename to new\n"]
        scopes = self.split(b"".join(files))
        self.assertGreaterEqual(len(scopes), 3)
        self.assertNotIn("@team", json.dumps(scopes))
        assigned = []
        for scope in scopes:
            assigned.extend(scope["files"])
            (self.root / "review.diff").write_bytes(b"".join(files))
            self.assertEqual(self.isolate(scope), b"".join(files[i] for i in scope["files"]))
        self.assertEqual(sorted(assigned), list(range(len(files))))

    def test_generated_bundle_keeps_full_diff_and_adjacent_source(self):
        path = b"lib/mcp-apps/studio-canvas-app-html.ts"
        bundle = b"diff --git a/" + path + b" b/" + path + b"\n[A1R1] +" + b"x"*120000 + b"\n"
        source = b"diff --git a/other b/other\n[A2R42] +new source\n"
        selected = self.isolate(self.split(bundle + source)[0])
        self.assertEqual((self.root / "review-bundle.diff").read_bytes(), bundle)
        self.assertIn(b"review-bundle.diff", selected)
        self.assertIn(source, selected)

    def save(self, scope, result):
        i = scope["id"]
        self.run_step(review, "report", ID=str(i), RESULT=json.dumps(result), DIGEST=scope["digest"])
        folder = self.root / "reports"
        folder.mkdir(parents=True, exist_ok=True)
        (self.root / f"review-{i}.json").replace(folder / f"review-{i}.json")

    def test_single_scope_report(self):
        self.assertEqual(collect["steps"][0]["with"]["merge-multiple"], "true")
        scopes = self.split(b"diff --git a/screen.js b/screen.js\n[A1R1] +new\n")
        self.save(scopes[0], report)
        self.run_step(collect, "combine", SCOPES=json.dumps(scopes))
        self.assertEqual(self.output("report"), report)
        (self.root / "reports/review-2.json").write_text("{}")
        self.run_step(collect, "combine", False, SCOPES=json.dumps(scopes))

    def test_combined_advisory_fails_closed(self):
        scopes = self.split(b"diff --git a/app/cloud/a b/app/cloud/a\n" + b"+a\n"*90000
                            + b"diff --git a/screen.js b/screen.js\n[A1R1] +new\n")
        self.assertEqual(len(scopes), 2)
        def combine(success):
            self.run_step(collect, "combine", success, SCOPES=json.dumps(scopes))
        self.save(scopes[1], report)
        combine(False)  # missing scope
        self.save(scopes[0], {**report, "verdict": "Looks good to merge"})
        combine(False)  # cannot hide a contradictory verdict in one scope
        self.save({**scopes[0], "digest": "stale"}, report)
        combine(False)
        self.save(scopes[0], {**report, "verdict": "Looks good to merge", "findings": []})
        combine(True)
        self.assertEqual(self.output("report")["verdict"], "Merge after fixes")
        self.save(scopes[0], {**report, "verdict": "Incomplete", "findings": [], "summary": "Partial @team"})
        combine(True)
        result = self.output("report")
        self.assertEqual(result["verdict"], "Incomplete")
        self.step(publish["steps"][0], False, RESULT=json.dumps(result))
        payload = json.loads((self.root / "requests").read_text())
        self.assertIn("Incomplete", payload["body"])
        self.assertIn("Partial ＠team", payload["body"])
        self.assertEqual(payload["comments"][0]["line"], 1)

    def test_overflow_is_explicit_and_prioritizes_blockers(self):
        scopes = self.split(b"diff --git a/lib/cloud/a b/lib/cloud/a\n" + b"+a\n"*90000
                            + b"diff --git a/screen.js b/screen.js\n[A1R1] +new\n")
        self.save(scopes[0], {**report, "findings": [{**report["findings"][0], "priority": "Should fix",
                                                       "detail": str(i)} for i in range(30)]})
        self.save(scopes[1], report)
        self.run_step(collect, "combine", SCOPES=json.dumps(scopes))
        result = self.output("report")
        self.assertEqual(result["verdict"], "Incomplete")
        self.assertIn("30 of 31", result["summary"])
        self.assertEqual(result["findings"][0]["priority"], "Must fix")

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
        self.assertEqual(publish["steps"][0]["env"]["ANCHORS"], "${{ needs.plan.outputs.anchors }}")
        self.assertEqual(plan["outputs"]["anchors"], "${{ steps.snapshot.outputs.anchors }}")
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
