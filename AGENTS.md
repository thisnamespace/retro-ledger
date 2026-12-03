# Writing in this repository

Prose meant for people goes through the humanise skill before it is committed, when that skill is available. That covers READMEs and other docs, changelog entries, commit messages, pull request descriptions, and code comments longer than a line. Code, tests, config and short interface labels are exempt.

Without the skill, follow its main rules:

- Say what a change touches and what you checked, by naming the command and the result. Don't call anything "fully tested" or "robust".
- Cut words that only add importance or polish, such as "crucial", "seamless" or "powerful".
- State the point directly instead of first knocking down one nobody made ("it isn't X, it's Y").
- Don't put a bold label in front of an ordinary sentence.
- Name a source or drop the claim.
- Use British spelling.

# Standards for every change

Run `npm test` before each commit. It needs Node 18 or later and no install.

## Commits

Commit subjects follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/), as `type(scope): Subject`, so the changelog can be built from the history. The types are `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore` and `revert`, and the scope is optional. The subject starts with a capital letter, says what the commit does ("Add", not "Added") and has no full stop. Pull request titles use the same format.

Use `feat` or `fix` for anything a person or agent running the skill would notice, such as `fix(ledger): Refuse a pattern with a nested repeat`. A breaking change has `!` before the colon and a `BREAKING CHANGE:` footer that says what breaks. The backwards compatibility rule below still decides whether it may be made.

When a commit holds a choice a reader would question, add a trailer that says who made it. `Human-Decision:` is a choice the owner made, and ends with where the owner said it: the issue, a review comment or the session. `Agent-Decision:` is a choice nobody had made, so the agent made it; say what was chosen and what was turned down. Most commits need neither. Never write `Human-Decision` for something the owner did not say.

## Security and privacy

`test/privacy.test.mjs`, `test/hardening.test.mjs` and `test/deja.test.mjs` hold the promises in the README's Privacy section. Never weaken or delete one of them. The scripts make no network connection, run nothing but `git log` and the opt-in `deja`, and have no dependencies. Keep it that way.

## Backwards compatibility

`ledger.schema.json` is version 1 and only gains optional fields. Each command keeps its name, its flags and the names in the JSON it prints. Node 18 stays supported. A change that breaks any of these needs the owner to ask for it, and a changelog entry that says so.

## Performance

`checkPattern`'s limits and the 2-second budget for counting stay as they are. Add no dependency.

## Accessibility

There is no interface here: the output is JSON for an agent, and the docs are plain text and tables. Say "does not apply" in a pull request unless the change adds something a person operates.
