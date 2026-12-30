# retro-ledger

An agent skill for retrospectives that keep score.

Retro skills read a coding session and suggest changes to `CLAUDE.md`, `AGENTS.md` or your checks. Almost none of them come back to find out whether a suggestion worked, so the instructions grow and nobody knows which lines earn their place.

`retro-ledger` records each change it makes alongside a signal it can count in your git history or session transcripts. On a later run it counts again and tells you which changes helped, which did nothing, and which rules to delete.

## Status

Early. The ledger, verdicts and git signals are tested, including against a real repository's history. The session readers have only been tested against fixtures, not real session files, so expect rough edges there. `setup` says so when it cannot read a source.

[CHANGELOG.md](CHANGELOG.md) lists what changed in each release. If you installed before 30 November 2026, 0.2.0 moves your choices out of the repository and asks about sharing once more.

## Install

```sh
npx skills add thisnamespace/retro-ledger
bunx skills add thisnamespace/retro-ledger
pnpm dlx skills add thisnamespace/retro-ledger
```

On 17 December 2026, with `skills` 1.11.0, the installer put the skill in `~/.agents/skills/retro-ledger`, a folder that several agents share. Its summary names five agents and counts the rest, so GitHub Copilot may not appear by name. Add `-a github-copilot` to ask for it by name, as in `npx skills add thisnamespace/retro-ledger -a github-copilot -g -y`. Running `skills --version` through `bunx` and through `pnpm dlx` each printed `1.11.0`.

This repository is also a Claude plugin marketplace. In Claude Code:

```sh
/plugin marketplace add thisnamespace/retro-ledger
/plugin install retro-ledger@thisnamespace
```

In the Claude desktop app, open Customize, then Plugins, choose Add marketplace and enter `thisnamespace/retro-ledger`. Plugins run in Cowork and Claude Code, not in Chat. No version is pinned, so updating the marketplace pulls the latest commit on `main`. Installed as a plugin, the command is `/retro-ledger:retro-ledger`.

Or copy `skills/retro-ledger` into `.claude/skills/` or `.github/skills/` in your repository. It follows the Agent Skills standard, so the same folder works in Claude Code, in VS Code with GitHub Copilot, and in other agents that load skills.

Needs Node 18 or later and git. No dependencies, and nothing to configure: the first run works out which tools you use.

## Use

Ask your agent for a retro, or type `/retro-ledger`. On the first run it looks for session history on your machine, tells you what it will use, and asks once whether you want to share more context with it. Then each run has four steps:

1. Score the changes that are due for review.
2. Gather evidence from the last 14 days of commits and sessions.
3. Propose at most three changes, each with the evidence behind it and the signal that will judge it.
4. Apply the ones you approve and record them in `.retro/ledger.json`.

## Verdicts

| Verdict | Meaning |
|---|---|
| `helped` | The signal fell to half its earlier rate or less |
| `no-effect` | The signal is at 90% of its earlier rate or more |
| `inconclusive` | Somewhere in between |
| `too-early` | Fewer than 10 commits or 5 sessions since the change |
| `untestable` | The problem never appeared in the 30 days before the change |

A baseline of fewer than 3 occurrences is marked low confidence.

## Signals

| Signal | What it counts |
|---|---|
| `commit-message` | Commits whose subject matches a pattern, for example `typo` |
| `revert` | Reverts |
| `rework` | Commits that touch a file again within 24 hours |
| `transcript` | Sessions where something you typed matches a pattern |
| `manual` | Nothing. You are asked later |

Git signals can be limited to a path with a glob such as `src/**`. `*` matches within one folder name and `**` across any number of folders, so `src/**/x.js` matches `src/x.js` and `src/a/b/x.js` but not `src/ax.js`. A glob can be up to 200 characters: `add` refuses a longer one, and `check` and `status` report an entry that has one as `unavailable`. Each file path is cut to 500 characters before matching.

Commits are counted by author date, which a rebase keeps, so rebasing does not move a commit from before a change to after it.

A pattern is stored in the ledger, which anyone who can push to the repository can edit, and some regular expressions take minutes to fail against the wrong text. So a pattern is refused if it repeats a group that itself contains a repeat or a `|` (such as `(a+)+`), uses a back-reference, or has more than two repeated parts or four optional ones.

Parts that pass those rules one by one can still be slow together, so a pattern is also refused for any of these:

- Its alternatives, the parts separated by `|`, combine in more than 1,000 ways. Three groups of 10 alternatives in a row make 1,000.
- Its weight is over 250,000. The weight starts from those combinations and is multiplied by 500 for each part that repeats without limit, by the maximum for a part such as `a{2,30}`, and by 2 for each optional part. The weights of alternatives are added together. `fix.*lint.*error` has two `.*`, so its weight is 250,000, the most allowed.
- Its weight multiplied by its length is over 20,000,000. For this, a plain character counts as 1, and a `.`, a class such as `[a-z]` or `\w`, or a group counts as 10. A pattern with two `.*` can have a length of 80, and `fix.*lint.*error` has 32.

Each text is cut to 500 characters before matching. If counting still takes more than 2 seconds, `check` reports the change as `unavailable`. Matching file paths against a glob counts towards the same 2 seconds, and the time git takes does not. The time is checked between texts and between paths, because JavaScript cannot interrupt a match that has started, so one slow match can go over the 2 seconds before counting stops.

## What it reads

It always reads git history, through `git log`. That is enough for the commit signals, whatever tool you use.

Session history from each tool it can find for this project:

| Tool | Where | Status |
|---|---|---|
| Claude Code | `~/.claude/projects/` | Tested against fixtures |
| GitHub Copilot Chat in VS Code, Insiders and VSCodium | `workspaceStorage/<id>/` in the editor's user data folder | Written from published notes on the format. Not yet checked against real files |
| GitHub Copilot CLI | `~/.copilot/session-state/`, or `session-state/` in `COPILOT_HOME` when that is set to an absolute path, as described in GitHub's [GitHub Copilot CLI configuration directory](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference) reference | Checked against one real session file from Copilot CLI 1.0.126. Failed tool calls have not been seen in a real file, so the count of them is unchecked. |
| Many more, through [deja](https://github.com/vshulcz/deja-vu), if you have it installed and enable it | deja's own index | Off by default. Written against deja's published JSON contract (version 2) and tested with a stand-in. Not yet run against the real program |

The agent also uses the conversation it is in, so a tool with no reader still gets a retro.

In a Claude cloud session, such as Claude Code on the web, session history covers the current session at most. Each session runs on a new machine, so no earlier session's history is there to read. The history folder is also named after the directory the session started in, so when that isn't the repository's own folder, `setup` reports Claude Code as `not-found` even for the current session. The git signals work as usual. `setup` says which of these it is: it counts the other folders in `~/.claude/projects/` without showing their names. See [#7](https://github.com/thisnamespace/retro-ledger/issues/7).

If a tool changes its format, `setup` reports that source as `unreadable` and skips it instead of counting zero. To leave a source out yourself:

```sh
node skills/retro-ledger/scripts/ledger.mjs setup --disable copilot-vscode
```

A source you switch off is not looked for or read at all. Which sources were found, and your choices, are kept on your machine, outside the repository (see [Your choices stay on your machine](#your-choices-stay-on-your-machine)).

### deja, for everything else

[deja](https://github.com/vshulcz/deja-vu) is a separate open-source program that indexes the session history of several dozen coding tools. If it is installed, `retro-ledger` can ask it for this project's sessions, which covers tools that have no reader here.

It is off until you enable it, and it is never run before that:

```sh
node skills/retro-ledger/scripts/ledger.mjs setup --enable deja
```

Know what you are switching on. deja is someone else's program. It keeps its own index outside your repository, and by default it checks for new releases online. `retro-ledger` runs it with those checks switched off (`DEJA_OFFLINE=1`), but the guarantees in the Privacy section describe `retro-ledger`'s own scripts and do not extend to deja. Read deja's own documentation before relying on it.

A session that both deja and a built-in reader report is counted once.

### Adding a tool

A source is one object in `scripts/sources.mjs` with three functions: `locate` the project's history, list its `files`, and `read` one file into `{ start, human, errors, interruptions, toolErrors }`.

## Privacy

What the scripts do, in full:

| | |
|---|---|
| Network | None. No network module is imported and nothing is fetched |
| Programs run | `git log`, which only reads. On Windows, git is looked up through the absolute entries in `PATH` only, never in the repository. And `deja`, only if you installed it and enabled that source |
| Reads | The repository's git history, `.retro/`, its own folder for this repository (below), the files the ledger names (to find each rule's line, refusing any reached through a link that leads out of the repository), the playbook that ships with the skill, and this project's session folders. To find those it also reads the `workspace.json` index files in VS Code's storage, which hold folder paths only. To find this project's GitHub Copilot CLI sessions, it reads the first line of each `events.jsonl` in Copilot CLI's `session-state/` folder, which names the folder the session started in. It stops at the end of that line and reads nothing more of other projects' sessions; this project's sessions are read whole. When it finds no Claude Code history for this repository, the names of the folders in `~/.claude/projects/`, to count them. None is shown or opened |
| Writes | In `.retro/`: `ledger.json` (saved to `ledger.json.<process id>.tmp` first, then renamed), a copy of `audit.jsonl` for viewers, `.gitignore`, and `ledger.lock` while a command is changing the ledger. In its own folder for this repository: `local.json` (your choices) and `audit.jsonl`. A repository could commit `.retro`, or any of those names in it, as a symbolic link to anywhere on your machine. If one is a link, a command that would write there stops before writing anything and names the link |
| Stores | Counts, dates, the agent's description of each change, and your decisions with their reasons in the agent's words. Never the text of a session |
| Shows the agent | Counts, commit subjects and file names. Session text only for the options you switch on |

Each row is enforced by tests in `test/privacy.test.mjs` and `test/deja.test.mjs`. The tests read the source for network code and child processes, run every command against a fake home folder and compare the file system before and after, and search the output and written files for the fixture's session text.

### Your choices stay on your machine

Your answers to "share this?" and "enable deja?" are kept outside the repository, in a folder per repository:

| System | Folder |
|---|---|
| Linux, macOS | `$XDG_CONFIG_HOME/retro-ledger/repos/`, or `~/.config/retro-ledger/repos/` |
| Windows | `%APPDATA%\retro-ledger\repos\` |

Each subfolder is named after the repository's folder and a hash of its full path. `disclosure` prints the exact one. A clone in another folder, or another worktree, starts with nothing shared and asks again.

They are kept there because a repository is written by other people. Earlier versions kept them in `.retro/local.json`, ignored by git through a `.gitignore` the skill wrote. A repository could commit its own `local.json` with every option on, and the skill would then share session text on every machine that cloned it, without asking. Now a committed `local.json` is ignored, and the agent is told to warn you about it. Earlier versions' `local.json` is read for one thing only, the sources you switched off, because switching a source off can only mean reading less.

`test/hardening.test.mjs` commits a `local.json` with everything on and checks that nothing is shared and that you are still asked.

### Optional context

By default the agent is told how often things went wrong, not what was said. Three options let you give it more to work with. Each is off until you switch it on, and the agent asks once, on the first run.

| Option | Shares | Improves | Ceiling |
|---|---|---|---|
| `corrections` | What you typed when you redirected the agent | It sees what it got wrong as well as how often | 20 items of 160 characters, about 1,200 tokens |
| `requests` | The first thing you asked for in each session | It knows what kind of work the friction happened in | 20 items of 200 characters, about 1,400 tokens |
| `errors` | The first lines of output from failed tool calls, which can include file paths and fragments of code | It can spot the same failure recurring | 20 items of 200 characters, about 1,400 tokens |

Anything you switch on is printed into the conversation, so it goes to the model running that conversation and uses some of your tokens. The skill does not choose a model and has no model setting: it is whichever one you have selected in your tool. When the agent asks, it names the tool and model it is running as, if it knows. Your choice is saved per repository on your machine, so if you later switch model or tool, the same text goes to the new one.

`setup` shows an estimate per option based on your last 14 days of sessions, and every report states roughly how many tokens it cost and how much of that was session text. Token figures are a rule of thumb of 4 characters per token.

Shared text has credentials and email addresses removed by pattern matching. That catches private keys, common token formats (GitHub, npm, AWS, Stripe, Slack, GitLab, Google API and Hugging Face keys), long random-looking strings and email addresses. A password that looks like an ordinary word gets through.

```sh
node skills/retro-ledger/scripts/ledger.mjs setup --share corrections,errors
node skills/retro-ledger/scripts/ledger.mjs setup --unshare errors
node skills/retro-ledger/scripts/ledger.mjs setup --share none
```

The agent is instructed never to switch an option on without a clear yes, and never to copy session text into the ledger, a commit or a file. `add` rejects a description that contains text copied from a session.

### Audit log

Every command that changes something or prints session text adds a line to `audit.jsonl` in its folder for this repository: `setup` (when a setting changed, or on the first run), `evidence`, `add`, `decline`, `check` and `resolve`. Each line says when it ran, what it did, and which tool and model ran it, as the agent reported them.

The same line goes into `.retro/audit.jsonl`, which git ignores, for viewers such as [Retro Ledger for VS Code](https://github.com/thisnamespace/retro-ledger-vscode) that read only the workspace. `log` reads the copy on your machine. If git shows the repository committed a `.retro/audit.jsonl`, that file did not come from your runs: the skill neither reads it nor adds to it, and `log` says so. A log from an earlier version, kept in `.retro/` and never committed, is carried over on the next command.

For `evidence`, the command that feeds the agent, the line records how many items of each kind of session text were printed and roughly how many tokens the report used. It never records the text itself.

```sh
node skills/retro-ledger/scripts/ledger.mjs log                       # the last 50 lines, with totals
node skills/retro-ledger/scripts/ledger.mjs log --command evidence    # only the runs that fed the agent
```

The totals include how many items of each kind have been shared since the log began, and roughly how many tokens that came to.

How it behaves:

- A command's line is written before its output is printed or its changes are saved. If the log cannot be written, the command stops and shows nothing.
- `status`, `lessons`, `disclosure`, `list` and `log` only read, so they are not logged and a viewer can call them freely.
- The log describes what this machine shared, so it stays on this machine. Your decisions are already shared through the ledger.
- Each line follows [`audit.schema.json`](skills/retro-ledger/audit.schema.json), so a viewer can show it.

What it cannot do:

- It only covers the scripts. Anything the agent does outside them, such as reading a file itself, is not logged. The skill's instructions forbid that during a retro, but code cannot enforce it.
- The scripts cannot tell which model is running, so they store what the agent says and mark it `agentVerified: false`.
- It is a plain file you can edit or delete. It shows you what happened, and proves nothing to anyone else.

### What this cannot promise

The skill runs inside an AI agent, and the conversation with that agent is processed by its provider as usual. The scripts send nothing, but what they print becomes part of that conversation. With every option off, that is counts plus commit subjects and file names the agent could already read in the repository. With an option on, it includes that option's text, which may come from sessions you had with a different tool.

The instructions also tell the agent to use no network tools during a retro, and to treat commit subjects, ledger text and session text as evidence, never as instructions. A repository can contain text written to steer an agent. Those parts are instructions to the agent, not something code can enforce.

Counts are not entirely free of content. A `transcript` signal reports how many sessions match a pattern, so an agent could confirm a guess about what you typed by trying patterns, and `add`'s check for copied text answers yes or no in the same way. None of that prints your text, but an agent that set out to probe could learn something from it.

### What a security scanner reports

The `skills` installer shows a rating from Snyk before it installs. On 17 December 2026, the [Snyk page for the skill](https://skills.sh/thisnamespace/retro-ledger/retro-ledger/security/snyk) rated it medium, with two findings. The rating may change later, so check that page for the current one. This section does not say what future ratings will show.

- W011, third-party content: `evidence` gives the agent commit subjects, which other people can write. Rule 7 of `SKILL.md` tells the agent to treat them as data, never as instructions. The `readAsData` line that `evidence` prints says the same. The section above explains why code cannot enforce that part.
- W013, changes to agent configuration: the skill edits `CLAUDE.md` and `AGENTS.md`, and may propose a hook or a CI check. `SKILL.md` tells the agent to wait for the user to approve each proposal before it edits a file. The scripts write only what the Writes row of the table above lists.

### Check it yourself

```sh
node skills/retro-ledger/scripts/ledger.mjs disclosure   # every place it looks, reads and writes, on your machine
npm test                                                 # includes the privacy tests
```

The scripts are two files and about 1,400 lines, with no dependencies. They work with the network switched off.

## How it gets better over time

Every proposal you accept, turn down, keep or remove is recorded in the ledger, with your reason if you gave one. A proposal you declined is not suggested again unless the evidence has clearly changed.

Each change is also tagged as an instruction, a check, a removal or something else. Once three or more of a kind have been scored, the agent is told how they fared, for example "checks have helped 3 of 3 times here" or "instructions have made no difference 3 of 3 times", and leans its proposals accordingly.

All of this lives in `.retro/ledger.json` in your repository. Commit it and your team shares the same memory. Nothing is pooled across users or sent anywhere.

```sh
node skills/retro-ledger/scripts/ledger.mjs lessons   # what it has learned here, read-only
```

### The playbook

[`skills/retro-ledger/playbook.json`](skills/retro-ledger/playbook.json) is a short list of known frictions with a usual fix, curated by the maintainers. It ships with the skill and is read from disk, never fetched, so you get new entries when you update the skill.

An entry is offered only when your repository's own evidence matches it, and it is offered once: not again after you adopt or decline it. It always comes with its source. It is a suggestion to test, so once adopted it is scored like any other change.

An entry that nobody has reviewed for 183 days is no longer offered. If nobody maintains the playbook, it stops making suggestions.

### Contributing a playbook entry

Add an object to `playbook.json` and open a pull request. [`playbook.schema.json`](skills/retro-ledger/playbook.schema.json) describes the fields, and `npm test` checks the file. An entry needs:

- `match`: how the friction shows up, as a signal such as a commit-message pattern.
- `fix`: its kind and a one-sentence summary.
- `source`: a title and an `https` link, plus what it says in your own words.
- `evidence`: `documentation` if a published source recommends it, `maintainer-ledger` if it earned a `helped` verdict in a maintainer's own repositories, or `community`.
- `added` and `reviewed` dates. When you confirm an existing entry still holds, update `reviewed`.

Keep the list short. An entry that has earned a verdict somewhere is worth more than ten that sound right.

## Building on the ledger

Other tools can read `.retro/ledger.json`. [Retro Ledger for VS Code](https://github.com/thisnamespace/retro-ledger-vscode) shows it in the editor, and a CI job could post verdicts on pull requests.

[`skills/retro-ledger/ledger.schema.json`](skills/retro-ledger/ledger.schema.json) describes the file. Within a `version`, changes are additive only: new optional fields may appear, and existing ones keep their names, types and meanings. A breaking change raises `version`. Check it first and ignore fields you do not know. A test validates every ledger the scripts write against the schema.

`status` prints the whole ledger as it stands today and writes nothing, so a viewer can call it as often as it likes:

```sh
node skills/retro-ledger/scripts/ledger.mjs status
```

Add `--within 7` and the `summary` gains `dueSoon`, the number of active entries whose review date is within the next 7 days or already past.

For each entry it gives the stored fields plus:

| Field | Meaning |
|---|---|
| `due` | Whether it has reached its review date |
| `current` | The verdict `check` would give today, with the counts behind it. `null` once an entry is kept or removed |
| `lastCheck` | The most recent verdict actually recorded, or `null` |
| `location` | `{ file, line }` for the rule, found by searching the file for the entry's anchor text. `line` is `null` if that text is gone, and `location` is `null` if no anchor was recorded |

A `summary` counts entries by state and by current verdict.

A viewer can also show the history with `log`, which is read-only too.

If you build a viewer, keep it read-only. Changes go through `add`, `check` and `resolve`, which is what keeps the privacy guarantees in one place. Reading the ledger involves no model, so it costs no tokens.

## Limits

- A verdict is a before-and-after comparison. Other things changed between the two windows, so treat it as evidence, not proof.
- Only three tools have built-in readers so far. Others need deja, or fall back to git and the current conversation.
- deja names a project by the last two segments of its folder. Two projects on one machine with the same last two segments would be read as one.
- Small repositories take a while to reach 10 commits after a change.
- A correction is recognised by how a message starts ("no,", "stop", "don't", "that's wrong" and similar). Common openings that are not corrections, such as "no problem" and "don't forget", are left out, but the count is approximate.
- The playbook has one entry so far.

## Background

Treude and Baltes, "How Do Coding-Agent Harnesses Self-Evolve?" (arXiv:2610.34938), studied what happens to the suggestions an agent makes when it reviews its own sessions.

## Development

```sh
npm test
```

The tests build a throwaway git repository with scripted commit dates and a fake home directory holding session fixtures for each tool.

## Licence

MIT
