# retro-ledger

An agent skill for retrospectives that keep score.

Retro skills read a coding session and suggest changes to `CLAUDE.md`, `AGENTS.md` or your checks. Almost none of them come back to find out whether a suggestion worked, so the instructions grow and nobody knows which lines earn their place.

`retro-ledger` records each change it makes alongside a signal it can count in your git history or session transcripts. On a later run it counts again and tells you which changes helped, which did nothing, and which rules to delete.

## Status

Early. The ledger, verdicts and git signals are tested, including against real git history. The session readers are tested against fixtures and have not yet been run on real session files, so expect rough edges there. `setup` tells you plainly when a source cannot be read.

## Install

```sh
npx skills add thisnamespace/retro-ledger
```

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

Git signals can be limited to a path with a glob such as `src/**`.

## What it reads

Git history always, through `git log`. That alone is enough for the commit signals, whatever tool you use.

Session history from each tool it can find for this project:

| Tool | Where | Status |
|---|---|---|
| Claude Code | `~/.claude/projects/` | Tested against fixtures |
| GitHub Copilot Chat in VS Code, Insiders and VSCodium | `workspaceStorage/<id>/` in the editor's user data folder | Written from published notes on the format. Not yet checked against real files |
| Many more, through [deja](https://github.com/vshulcz/deja-vu), if you have it installed and enable it | deja's own index | Off by default. Written against deja's published JSON contract (version 2) and tested with a stand-in. Not yet run against the real program |

The agent also uses the conversation it is in, so a tool with no reader still gets a retro.

If a tool changes its format, `setup` reports that source as `unreadable` and skips it instead of counting zero. To leave a source out yourself:

```sh
node skills/retro-ledger/scripts/ledger.mjs setup --disable copilot-vscode
```

A source you switch off is not looked for or read at all. Which sources were found, and your choices, are kept in `.retro/local.json`, which is ignored by git because it differs per machine.

### deja, for everything else

[deja](https://github.com/vshulcz/deja-vu) is a separate open-source program that indexes the session history of several dozen coding tools. If it is installed, `retro-ledger` can ask it for this project's sessions, which covers tools that have no reader here.

It is off until you enable it, and it is never run before that:

```sh
node skills/retro-ledger/scripts/ledger.mjs setup --enable deja
```

Know what you are switching on. deja is someone else's program. It keeps its own index outside your repository, and by default it checks for new releases online. `retro-ledger` runs it with those checks switched off (`DEJA_OFFLINE=1`), but the guarantees in the Privacy section describe `retro-ledger`'s own scripts and do not extend to deja. Read deja's own documentation before relying on it.

A session that both deja and a built-in reader report is counted once.

### Adding a tool

A source is one object in `scripts/sources.mjs` with three functions: `locate` the project's history, list its `files`, and `read` one file into `{ start, human, errors, interruptions, toolErrors }`. The two built-in ones are about 40 lines each.

## Privacy

What the scripts do, in full:

| | |
|---|---|
| Network | None. No network module is imported and nothing is fetched |
| Programs run | `git log`, which only reads. And `deja`, only if you installed it and enabled that source |
| Reads | The repository's git history, `.retro/`, the files the ledger names (to find each rule's line), the playbook that ships with the skill, and this project's session folders. To find those it also reads the `workspace.json` index files in VS Code's storage, which hold folder paths only |
| Writes | Four files, all in `.retro/`: `ledger.json`, `local.json`, `audit.jsonl`, `.gitignore` |
| Stores | Counts, dates, the agent's description of each change, and your decisions with their reasons in the agent's words. Never the text of a session |
| Shows the agent | Counts, commit subjects and file names. Session text only for the options you switch on |

Each row is enforced by tests in `test/privacy.test.mjs` and `test/deja.test.mjs`. The tests read the source for network code and child processes, run every command against a fake home folder and compare the file system before and after, and search the output and written files for the fixture's session text.

### Optional context

By default the agent is told how often things went wrong, not what was said. Three options let you give it more to work with. Each is off until you switch it on, and the agent asks once, on the first run.

| Option | Shares | Improves | Ceiling |
|---|---|---|---|
| `corrections` | What you typed when you redirected the agent | It sees what it got wrong, not just how often | 20 items of 160 characters, about 1,200 tokens |
| `requests` | The first thing you asked for in each session | It knows what kind of work the friction happened in | 20 items of 200 characters, about 1,400 tokens |
| `errors` | The first lines of output from failed tool calls, which can include file paths and fragments of code | It can spot the same failure recurring | 20 items of 200 characters, about 1,400 tokens |

Anything you switch on is printed into the conversation, so it goes to the model running that conversation and uses some of your tokens. The skill does not choose a model and has no model setting: it is whichever one you have selected in your tool. When the agent asks, it names the tool and model it is running as, if it knows. Your choice is saved per repository on your machine, so if you later switch model or tool, the same text goes to the new one.

`setup` shows an estimate per option based on your last 14 days of sessions, and every report states roughly how many tokens it cost and how much of that was session text. Token figures are a rule of thumb of 4 characters per token.

Credentials and email addresses are removed from shared text on a best-effort basis.

```sh
node skills/retro-ledger/scripts/ledger.mjs setup --share corrections,errors
node skills/retro-ledger/scripts/ledger.mjs setup --unshare errors
node skills/retro-ledger/scripts/ledger.mjs setup --share none
```

The agent is instructed never to switch an option on without a clear yes, and never to copy session text into the ledger, a commit or a file. `add` rejects a description that contains text copied from a session.

### Audit log

Every command that changes something or prints session text adds a line to `.retro/audit.jsonl`: `setup`, `evidence`, `add`, `decline`, `check` and `resolve`. Each line says when it ran, what it did, and which tool and model ran it, as the agent reported them.

For `evidence`, the command that feeds the agent, the line records how many items of each kind of session text were printed and roughly how many tokens the report used. It never records the text itself.

```sh
node skills/retro-ledger/scripts/ledger.mjs log                       # the last 50 lines, with totals
node skills/retro-ledger/scripts/ledger.mjs log --command evidence    # only the runs that fed the agent
```

The totals include how many items of each kind have been shared since the log began, and roughly how many tokens that came to.

How it behaves:

- **Written first.** A command's line is written before its output is printed or its changes are saved. If the log cannot be written, the command stops and shows nothing.
- **Read-only commands are not logged.** `status`, `lessons`, `disclosure`, `list` and `log` write nothing, so a viewer can call them freely.
- **Local only.** It describes what this machine shared, so it is ignored by git. Your decisions are already shared through the ledger.
- **Published shape.** Each line follows [`audit.schema.json`](skills/retro-ledger/audit.schema.json), so a viewer can show it.

What it cannot do:

- **It covers the scripts, not the agent.** Anything the agent does outside them, such as reading a file itself, is not logged. The skill's instructions forbid that during a retro, but code cannot enforce it.
- **The model is as reported.** The scripts cannot tell which model is running, so they store what the agent says and mark it `agentVerified: false`.
- **It is not tamper-proof.** It is a plain file you can edit or delete. It tells you what happened; it does not prove it to anyone else.

### What this cannot promise

The skill runs inside an AI agent, and the conversation with that agent is processed by its provider as usual. The scripts send nothing, but what they print becomes part of that conversation. With every option off, that is counts plus commit subjects and file names the agent could already read in the repository. With an option on, it includes that option's text, which may come from sessions you had with a different tool.

The instructions also tell the agent to use no network tools during a retro. That part is an instruction, not something code can enforce.

### Check it yourself

```sh
node skills/retro-ledger/scripts/ledger.mjs disclosure   # every place it looks, reads and writes, on your machine
npm test                                                 # includes the privacy tests
```

The scripts are two files and about 900 lines, with no dependencies. They work with the network switched off.

## How it gets better over time

**It remembers your decisions.** Every proposal you accept, turn down, keep or remove is recorded in the ledger, with your reason if you gave one. A proposal you declined is not suggested again unless the evidence has clearly changed.

**It learns what works in your repository.** Each change is tagged as an instruction, a check, a removal or something else. Once three or more of a kind have been scored, the agent is told how they fared, for example "checks have helped 3 of 3 times here" or "instructions have made no difference 3 of 3 times", and leans its proposals accordingly.

All of this lives in `.retro/ledger.json` in your repository. Commit it and your team shares the same memory. Nothing is pooled across users or sent anywhere.

```sh
node skills/retro-ledger/scripts/ledger.mjs lessons   # what it has learned here, read-only
```

### The playbook

[`skills/retro-ledger/playbook.json`](skills/retro-ledger/playbook.json) is a short list of known frictions with a usual fix, curated by the maintainers. It ships with the skill and is read from disk, never fetched, so you get new entries when you update the skill.

An entry is offered only when your repository's own evidence matches it, and it is offered once: not again after you adopt or decline it. It always comes with its source. It is a suggestion to test, so once adopted it is scored like any other change.

Entries go stale. One that nobody has reviewed for 183 days is no longer offered, so an unmaintained playbook goes quiet instead of going wrong.

### Contributing a playbook entry

Add an object to `playbook.json` and open a pull request. [`playbook.schema.json`](skills/retro-ledger/playbook.schema.json) describes the fields, and `npm test` checks the file. An entry needs:

- `match`: how the friction shows up, as a signal such as a commit-message pattern.
- `fix`: its kind and a one-sentence summary.
- `source`: a title and an `https` link, plus what it says in your own words.
- `evidence`: `documentation` if a published source recommends it, `maintainer-ledger` if it earned a `helped` verdict in a maintainer's own repositories, or `community`.
- `added` and `reviewed` dates. When you confirm an existing entry still holds, update `reviewed`.

Keep the list short. An entry that has earned a verdict somewhere is worth more than ten that sound right.

## Building on the ledger

`.retro/ledger.json` is meant to be read by other tools: an editor panel, a CI job, a dashboard. Two things make that safe to rely on.

**A published schema.** [`skills/retro-ledger/ledger.schema.json`](skills/retro-ledger/ledger.schema.json) describes the file. Within a `version`, changes are additive only: new optional fields may appear, and existing ones keep their names, types and meanings. A breaking change raises `version`. Check it first and ignore fields you do not know. A test validates every ledger the scripts write against the schema.

**A read-only command.** `status` prints the whole ledger as it stands today and writes nothing, so a viewer can call it as often as it likes:

```sh
node skills/retro-ledger/scripts/ledger.mjs status
```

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
- Only two tools have built-in readers so far. Others need deja, or fall back to git and the current conversation.
- deja names a project by the last two segments of its folder. Two projects on one machine with the same last two segments would be read as one.
- Small repositories take a while to reach 10 commits after a change.

## Background

Treude and Baltes, "How Do Coding-Agent Harnesses Self-Evolve?" (arXiv:2610.34938), studied what happens to the suggestions an agent makes when it reviews its own sessions.

## Development

```sh
npm test
```

The tests build a throwaway git repository with scripted commit dates and a fake home directory holding session fixtures for each tool.

## Licence

MIT
