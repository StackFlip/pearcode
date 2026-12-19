const upstream = { owner: "pingdotgg", repo: "t3code" };
const url = "https://github.com/pingdotgg/t3code";

module.exports = async function sync({ github, context, exec, assignee }) {
  const { repos, issues, pulls } = github.rest;
  const { repo, sha } = context;
  const { data: release } = await repos.getLatestRelease(upstream);
  const tag = release.tag_name;
  if (release.draft || release.prerelease || !/^v\d+\.\d+\.\d+$/.test(tag)) return;

  // Pear Code and T3 Code can have different commits under the same tag.
  const { data: target } = await repos.getCommit({ ...upstream, ref: tag, per_page: 1 });
  const { data: diff } = await repos.compareCommitsWithBasehead({
    ...repo,
    basehead: `${sha}...${target.sha}`,
    per_page: 1,
  });
  if (!diff.ahead_by) {
    console.log(`Already includes ${tag}`);
    return;
  }

  const branch = `sync/t3code-${tag}`;
  const marker = `<!-- t3code-sync:${tag} -->`;
  const tracked = await github.paginate(issues.listForRepo, {
    ...repo,
    creator: "github-actions[bot]",
    state: "all",
    per_page: 100,
  });
  const existing = tracked.find((issue) => !issue.pull_request && issue.body?.includes(marker));
  const conflictMarker = `<!-- conflicts:${sha} -->`;
  if (existing?.state === "closed" || existing?.body?.includes(conflictMarker)) return;
  const { data: previous } = await pulls.list({
    ...repo,
    head: `${repo.owner}:${branch}`,
    state: "all",
  });
  if (previous.length) return;

  const base = diff.merge_base_commit.sha;
  const title = `Sync Pear Code with T3 Code ${tag}`;
  const links = `[Release notes](${url}/releases/tag/${tag}) · [Upstream changes](${url}/compare/${base}...${target.sha})`;
  const git = async (...args) => {
    const result = await exec.getExecOutput("git", args, { silent: true, ignoreReturnCode: true });
    if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr}`);
    return result.stdout.trim();
  };

  // Compute the merge without checking out or executing upstream files.
  await git("fetch", "--no-tags", "--depth=1", "--filter=blob:none", "origin", base, target.sha);
  const merge = await exec.getExecOutput(
    "git",
    [
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      `--merge-base=${base}`,
      sha,
      target.sha,
    ],
    { ignoreReturnCode: true, silent: true },
  );
  if (![0, 1].includes(merge.exitCode)) throw new Error(merge.stderr);
  const [tree, ...paths] = merge.stdout.trim().split("\n");
  const workflows = await git("diff", "--name-only", base, target.sha, "--", ".github/workflows");
  const review = [
    links,
    "",
    "- [ ] Verify xsim, Device Panel and agent device control",
    "- [ ] Check Pear Code branding and packaging",
    "- [ ] Review and run CI before merging with a merge commit",
  ];
  if (workflows) {
    review.push(
      "",
      "Review upstream workflow changes separately. Pear Code keeps its own workflows.",
      "",
      "~~~",
      workflows,
      "~~~",
    );
  }
  if (merge.exitCode === 1) {
    review.push(
      "",
      conflictMarker,
      "Resolve these conflicts manually before opening a PR.",
      "",
      "~~~",
      ...paths,
      "~~~",
    );
  }

  const issue =
    existing ??
    (
      await issues.create({
        ...repo,
        title,
        body: [marker, ...review].join("\n"),
        labels: ["upstream", "maintenance"],
        assignees: [assignee],
      })
    ).data;
  console.log(`Tracking ${tag} in #${issue.number}`);
  if (merge.exitCode === 1) return;

  const ref = `refs/heads/${branch}`;
  if (await git("ls-remote", "--heads", "origin", ref)) {
    // A previous run can leave a branch behind if GitHub denies PR creation.
    const { data: head } = await repos.getCommit({ ...repo, ref: branch, per_page: 1 });
    if (head.parents[1]?.sha !== target.sha) {
      throw new Error(`Refusing to reuse ${branch} without the expected upstream parent`);
    }
  } else {
    // GITHUB_TOKEN cannot publish workflow changes. Keep the fork's CI and release policy.
    await git("read-tree", tree);
    await git(
      "restore",
      "--staged",
      "--ignore-skip-worktree-bits",
      "--source=HEAD",
      "--",
      ".github/workflows",
    );
    const result = await git("write-tree");
    if (result === (await git("rev-parse", "HEAD^{tree}"))) return;
    const commit = await git(
      "-c",
      "user.name=github-actions[bot]",
      "-c",
      "user.email=41898282+github-actions[bot]@users.noreply.github.com",
      "commit-tree",
      result,
      "-p",
      sha,
      "-p",
      target.sha,
      "-m",
      `chore: ${title}`,
    );
    await git("push", `--force-with-lease=${ref}:`, "origin", `${commit}:${ref}`);
  }

  await pulls.create({
    ...repo,
    head: branch,
    base: "main",
    draft: true,
    title: `chore: ${title}`,
    body: [`Closes #${issue.number}`, "", ...review].join("\n"),
  });
};
