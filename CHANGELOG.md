# Changelog

Installs follow `main`, so a tag marks a point worth naming, not a separate build. Dates are UTC.

## Unreleased

### Added

- `status --within DAYS` adds `summary.dueSoon` to the output. DAYS is a whole number from 1 to 365. `dueSoon` counts the active entries whose review date is on or before today plus DAYS, including those already due. Without the flag, the output of `status` is unchanged. ([#27](https://github.com/thisnamespace/retro-ledger/issues/27))
- A new source, `copilot-cli`, reads GitHub Copilot CLI sessions. This is a new location read: `events.jsonl` in each folder of `~/.copilot/session-state/`, or of `session-state/` in `COPILOT_HOME` when that is set to an absolute path. To find this repository's sessions it reads the first line of each, and stops at the end of that line in another project's session. It is on by default, and `setup --disable copilot-cli` switches it off. The reader was checked against one real session file from Copilot CLI 1.0.126, in which no tool call failed. ([#37](https://github.com/thisnamespace/retro-ledger/issues/37))

### Changed

- When `setup` finds no Claude Code history for the repository, it says why in a `note`: there is no `~/.claude/projects/` folder, it is empty, or it holds other project folders but none for this repository, as happens when a cloud session starts in a different directory. It counts those folders and never shows their names or opens them. The README and `disclosure` list the new read. ([#7](https://github.com/thisnamespace/retro-ledger/issues/7), [#18](https://github.com/thisnamespace/retro-ledger/issues/18))
- The README says what a Claude cloud session can read of session history. ([#7](https://github.com/thisnamespace/retro-ledger/issues/7))
- The README gives the Bun and pnpm install commands, says where the installer puts the skill and how it names agents, lists GitHub Copilot CLI's session folder, and explains the two findings the Snyk scan reports. ([#38](https://github.com/thisnamespace/retro-ledger/issues/38))

### Fixed

- On Windows, git is now looked up through the absolute entries in `PATH` only. Before, Windows checked the current folder first, so a `git.exe` or `git.com` committed to a repository's root could run in place of your own git as soon as the agent ran `setup`. If your `PATH` names git's folder with a relative entry, such as `tools`, change it to the full path. Nothing changes on Linux or macOS. ([#40](https://github.com/thisnamespace/retro-ledger/issues/40))
- With deja switched on, retro-ledger runs the program that `setup` lists under `locations`. Before, it ran the name `deja` and let the operating system look it up again, and on Windows that search checks the current folder first, so a `deja.exe` or `deja.com` committed to a repository's root could run in place of the one on your `PATH`. A `deja.cmd` is still never run: `setup` reports deja as `unreadable`. ([#31](https://github.com/thisnamespace/retro-ledger/issues/31))
- retro-ledger no longer writes through a symbolic link in `.retro/`. A repository could commit `.retro`, or the `.gitignore`, `ledger.json`, `audit.jsonl`, `ledger.lock` or `ledger.json.<process id>.tmp` in it, as a link to somewhere else on your machine, and the commands that write in `.retro/` would then change files there. Now a command that would write in `.retro/` stops first and names the link. A lock or temporary file left by a crash is deleted and created again instead of written over. ([#33](https://github.com/thisnamespace/retro-ledger/issues/33))
- `[]` or `[^]` in a pattern could hide a refused shape after it, so `[^](a+)+$[^]` was accepted. The check now reads both as complete character classes, as JavaScript does. A pattern already in a ledger that relied on this comes back from `check` and `status` as `unavailable`. ([#34](https://github.com/thisnamespace/retro-ledger/issues/34))
- Some patterns the check accepted could still take minutes on one text, such as a row of 28 `(?:.|.)`. The earlier rules stay, and a pattern is now also refused when its alternatives combine in more than 1,000 ways, when its repeats, optional parts and alternatives multiply to more than 250,000, or when that figure multiplied by the pattern's length is over 20,000,000. The README explains how each is counted. A pattern already in a ledger that is over one of these limits comes back from `check` and `status` as `unavailable`; record the change again with a simpler one. ([#34](https://github.com/thisnamespace/retro-ledger/issues/34))
- A path glob with many `*`, such as `*a` 12 times and then `b`, could take most of a minute on one file name, and nothing limited it. Globs are now matched without a regular expression, with the same answers, and count towards the same 2 seconds as patterns. `add` refuses a glob over 200 characters, and `check` and `status` report an entry already in a ledger that has one as `unavailable`. File paths are cut to 500 characters before matching. ([#34](https://github.com/thisnamespace/retro-ledger/issues/34))

## 0.2.0, 30 November 2026

The first tagged release. If you installed the skill from `main` before 30 November, read the first section.

### If you used it before

- Your choices are now kept on your machine, outside the repository, in `~/.config/retro-ledger/repos/` (`%APPDATA%\retro-ledger\repos\` on Windows). The skill asks about sharing once more, because the old `.retro/local.json` could have come from the repository. Sources you switched off stay off.
- The audit log moves to the same folder. An old `.retro/audit.jsonl` that git shows was never committed is carried over on the next command. A copy of each new line still goes into `.retro/audit.jsonl` for viewers such as the VS Code extension.
- Start every retro with `setup`. It's quick, and a run that changes nothing isn't logged.
- `.retro/.gitignore` gains `ledger.lock`.

### Fixed

- A repository could commit `.retro/local.json` with sharing switched on, and the skill would then share session text without asking. A committed `local.json` is now ignored, and the agent warns you about it.
- A committed `.retro/audit.jsonl` is neither read nor added to.
- Commit subjects, ledger text and session text are treated as data. The evidence report says so, and SKILL.md tells the agent not to follow instructions it finds in them.
- Patterns that can take minutes to match, such as `(a+)+`, are refused. `check` reports a change whose pattern can't be counted as `unavailable` instead of hanging.
- Rule files reached through a symbolic link that leads out of the repository aren't read.
- The check for copied text no longer reads session sources you switched off.
- New ids follow the highest in use, so they don't repeat after an entry is removed. If two entries share an id, for example after merging two branches, `resolve` stops instead of guessing.
- Two runs can't change the ledger at once: commands that write it hold `.retro/ledger.lock`.
- `--days abc` and similar give a clear error. A value that starts with `--` can be written as `--name=value`.
- In path patterns, `src/**/x.js` no longer matches `src/ax.js`, and `?` matches one character.
- Commits are counted by author date, so a rebase doesn't move them from before a change to after it.
- "No problem", "don't forget" and "wait for CI" no longer count as corrections. Pasted HTML counts as something you typed.
- Stripe, Google API, GitLab, AWS session and Hugging Face keys are removed from shared text.
- Session history, and deja if you use it, is read once per command, not once per signal.

### Added

- The repository is a Claude plugin marketplace, so the skill installs as a plugin in Claude Code and the desktop app.

## Before 0.2.0, 29 November 2026

The first version on `main`: the ledger and its verdicts, git and session signals, readers for Claude Code and GitHub Copilot Chat plus deja if you switch it on, opt-in sharing with token estimates, recorded decisions and lessons, the playbook, the audit log, and JSON Schemas for the ledger, audit log and playbook.
