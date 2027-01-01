// Runs the script of the Gitea workflow against local copies of both repositories.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { ROOT } from "./helpers/cli.mjs";

const workflow = readFileSync(join(ROOT, ".gitea", "workflows", "sync-public.yml"), "utf8");
const script = workflow.slice(workflow.indexOf("run: |\n") + 7).replace(/^ {10}/gm, "");

describe("sync from Gitea to GitHub", () => {
  let dir, gitea, github, work;
  const exec = (command, args, cwd, env) => spawnSync(command, args, { cwd, encoding: "utf8", env: {
    PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", ...env } });
  const git = (cwd, ...args) => {
    const r = exec("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], cwd);
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (file, text, message) => { writeFileSync(join(work, file), text); git(work, "add", "-A"); git(work, "commit", "-qm", message); };
  const publish = (remote, from, file, text) => {
    git(work, "fetch", "-q", remote); git(work, "checkout", "-q", "-B", "tmp", from); commit(file, text, `${file} on ${remote}`);
    git(work, "push", "-q", remote, "HEAD:main");
  };
  const show = (repo, file) => git(repo, "show", `main:${file}`);
  // Like actions/checkout: a fresh clone, on a branch or on a tag without a local main.
  const sync = (ref = "main") => {
    const runner = mkdtempSync(join(dir, "runner-"));
    git(dir, "clone", "-q", gitea, runner);
    git(runner, "checkout", "-q", "--detach", ref === "main" ? "origin/main" : ref);
    git(runner, "branch", "-D", "main");
    if (ref === "main") git(runner, "checkout", "-q", "-B", "main", "origin/main");
    return exec("bash", ["-e", "-c", script], runner, { PAT_GIT: "x", GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.${github}.insteadOf`, GIT_CONFIG_VALUE_0: "https://x-access-token:x@github.com/jamieede123/TrueNAS-Skill.git" });
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sync-test-"));
    [gitea, github, work] = ["gitea.git", "github.git", "work"].map((n) => join(dir, n));
    for (const r of [gitea, github]) git(dir, "init", "-q", "--bare", "-b", "main", r);
    git(dir, "init", "-q", "-b", "main", work);
    git(work, "remote", "add", "gitea", gitea); git(work, "remote", "add", "github", github);
    commit("a", "1\n", "first");
    for (const r of ["gitea", "github"]) git(work, "push", "-q", r, "main");
  });
  afterEach(() => rmSync(dir, { recursive: true }));

  test("a change on Gitea reaches GitHub", () => {
    publish("gitea", "gitea/main", "a", "2\n");
    const r = sync();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(git(github, "rev-parse", "main"), git(gitea, "rev-parse", "main"));
  });

  test("a squashed copy of GitHub's commits does not stop later changes", () => {
    publish("github", "github/main", "b", "1\n"); publish("github", "github/main", "b", "2\n");
    const kept = git(github, "rev-parse", "main");
    publish("gitea", "gitea/main", "b", "2\n"); // the same result as one commit
    for (const text of ["3\n", "4\n"]) {
      publish("gitea", "gitea/main", "b", text);
      const r = sync();
      assert.equal(r.status, 0, r.stderr);
      assert.equal(show(github, "b"), text.trim());
    }
    git(github, "merge-base", "--is-ancestor", kept, "main");
  });

  test("a change made only on GitHub is kept", () => {
    publish("github", "github/main", "b", "github\n"); publish("gitea", "gitea/main", "a", "2\n");
    const r = sync();
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([show(github, "a"), show(github, "b")], ["2", "github"]);
  });

  test("conflicting changes stop the sync and leave GitHub alone", () => {
    publish("github", "github/main", "a", "github\n"); publish("gitea", "gitea/main", "a", "gitea\n");
    assert.notEqual(sync().status, 0);
    assert.equal(show(github, "a"), "github");
  });

  test("a new tag reaches GitHub", () => {
    publish("gitea", "gitea/main", "a", "2\n");
    git(work, "tag", "v9", "HEAD"); git(work, "push", "-q", "gitea", "v9");
    const r = sync("v9");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(git(github, "rev-parse", "v9^{commit}"), git(gitea, "rev-parse", "main"));
  });
});
