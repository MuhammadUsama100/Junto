# Integration and capability matrix

Junto 0.3.0 adds a readable live conversation view and captured-chat continuation. Verification status below distinguishes executable local tests from external integrations.

| Component | Implemented behavior | Verification boundary |
| --- | --- | --- |
| VS Code | Stable APIs, workspace extension, sidebar, vertical range stripes, hover/CodeLens, feature webview | Isolated extension-host checks; see VALIDATION.md |
| Git | Index snapshot, partial staging, multiple features, local commit, rebuild, linked worktrees, sibling/merge lineage | Temporary repositories and real Git operations |
| Existing hooks | No hook installation or replacement; normal Git hooks run; post-commit content is checked | Passing/failing fixture hooks; broad hook-manager combinations not tested |
| Terminal/agent-created commits | Existing reviewed records may be committed with normal Git | No automatic preparation coverage; use Junto's dedicated commit action |
| Codex source | Automatic workspace-scoped JSONL discovery in sessions/archives; explicit import retained | Native-format fixtures, including Bedrock provider metadata; existing local VS Code source schema inspected read-only |
| Claude Code source | Automatic discovery in projects, including nested transcript directories; explicit import retained | Native-format fixtures with UUIDs, tool blocks, and Bedrock-style model IDs; existing local schema inspected read-only |
| API / subscription / Bedrock | Capture uses local native transcript format; no credentials or billing integration needed | Six source fixtures covering both agents and these route variations; no live authentication or paid calls tested |
| Capture UI | Activates without `.agent`; captured chat sidebar/card, local code links/markers before staging, persisted snapshots | Isolated host and source tests; arbitrary shell writes do not produce automatic range attribution |
| Diagnostics | Show Logs without a Git repo; capture status, paths, counters, errors; original unsupported log locator | Unit and isolated host checks; no credentials or transcript text in scan output |
| Generic source | Explicit JSON transcript with stable IDs and declared completeness | Fixture-tested |
| OpenAI provider | Configurable model, Responses Structured Outputs, validated references, local cache, SecretStorage key | HTTP contract tests with fixtures; no paid/live call performed |
| Local grouping | User-intent segments with thematic path suggestions; split/merge/rename/reassign | Domain tests; heuristic, always requires review |
| AI grouping | Structured feature groups and source-linked contribution summaries | Provider boundary implemented; live automatic grouping remains unverified |
| Codex IDE | Captured chat: activate extension, `chatgpt.newChat`, then `chatgpt.addFileToThread(fileUri)`; copied reference retained. Shared-feature flow retains focus/copy. | Official command documentation and installed 26.1007.21434 implementation inspected read-only; fake dispatcher tests. Commands expose no attachment acknowledgement; no live chat action tested. |
| Claude IDE | Captured chat: `claude-vscode.editor.open(undefined, prompt)` for inspected 2.1.318 only; other versions open a new tab with paste fallback. Shared-feature flow retains focus/copy. | Installed manifest, command handler and composer prefill implementation inspected read-only; fake dispatcher tests; live UI integration unverified. |
| Captured handoff | Private `.txt` file with full available transcript, workspace and code paths; URI/reference sent on explicit Continue click; file link available in Junto | File-content, unique-path, permissions and fallback tests. Agent must be able to read the extension host file. |
| CLI | Detect executable separately; generate interactive `codex` / `claude` commands | Bash command executed against fake CLI to verify argv; Zsh/Powershell quoting unit-tested only |
| Draft protection | Captured Continue requests a fresh chat/tab. Claude mention broadcasting is avoided. No simulated keys, prompt submission or session DB writes. | Command-dispatch tests; existing shared-feature focus/copy flow unchanged. |
| N contributors | Unbounded model and contributor lists; bounded visual stripes | 3, 10 and 100-contributor cases |
| Mapping | Exact and uniquely moved content; explicit historical/unresolved fallback | Movement, ambiguity and deletion tests |
| Shared access | Repository files only; read without agent/provider accounts | Fresh-clone tests |

## Deliberate limits

- Direct gutter click events are not exposed by stable VS Code decorations. Use CodeLens or hover.
- Contributions remain separately attributable. The card presents their summaries and explicit retained/superseded decisions; it does not invent a single automatically reconciled “current truth” across a branching history.
- Capture polls native session directories every 30 seconds with bounded work and unchanged-file caching. It does not use filesystem watchers, inspect authentication stores, attach to processes, or mutate agent logs/databases. Raw API/browser clients need explicit export/import.
- Each capture source must identify this workspace or a same-repository subdirectory. Missing metadata, cross-workspace logs, nested repositories and symlink logs are excluded. Source locations are configured in host user settings. Remote/cloud logs require access on that host.
- Local captured chats are not automatically shared or committed. Existing reviewed import drafts are preserved when reopening a capture for review.
- Capture skips individual sources above 32 MB with diagnostics and an original-log locator. A pass processes at most 256 changed files and roughly 64 MB of reads; pending files continue next time. Directory traversal has depth/entry limits and reports when more specific source directories are needed.
- Code hints from explicit edit requests are associations, not proof of authorship or tool success. Only uniquely matching text receives a range marker. A historical file link remains when matching content is unavailable.
- Native logs can omit messages, images, reasoning, or compacted context. Only available visible text and relevant tool events are saved; images are labeled unavailable as text.
- Hook setup, hook-manager chaining, terminal interceptors and agent commit hooks are deferred. Expensive preparation occurs before the dedicated commit action.
- Symbol-aware/AST mapping and automatic rename discovery are deferred. Missing renamed paths stay historical.
- Color does not establish authorship. Stripes show contributors to the feature in HEAD, while each anchor retains its own contribution and evidence.
- Prepared records are visible in cards but not rendered as committed markers or offered as a committed continuation baseline.
- No workflow can hold an exclusive Git lock throughout interactive human review. Junto rechecks immediately before commit and verifies the resulting tree/history after hooks; concurrent modifications produce explicit failures.
- A complete human two-person usability study, theme/screen-reader audit, real-agent compatibility certification and live provider acceptance remain future work.

## Official integration references

Implementation checked against the official OpenAI pages on 2026-11-05:

- [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs): Responses `text.format`, JSON Schema, strict validation.
- [Codex IDE commands](https://developers.openai.com/codex/ide/commands): `chatgpt.openSidebar`, `chatgpt.newChat`, `chatgpt.addFileToThread`. Documented command names do not prove arbitrary argument support or version-tested automatic insertion.
- [Codex advanced configuration](https://developers.openai.com/codex/config-advanced/): local state under `CODEX_HOME`, default `~/.codex`, and provider configuration. Native session-directory structure was also inspected locally.
- [Claude Code settings](https://code.claude.com/docs/en/settings): `CLAUDE_CONFIG_DIR` changes the location of session history. Official Markdown fetched from the corresponding `.md` page.

Additional reference links:

- [Claude Code in VS Code](https://code.claude.com/docs/en/vs-code)
- [Claude Code hooks](https://code.claude.com/docs/en/hooks)
- [VS Code API](https://code.visualstudio.com/api/references/vscode-api)
- [Git hooks](https://git-scm.com/docs/githooks)

Codex commands: https://developers.openai.com/codex/ide/commands . Claude command arguments are version-gated from installed source inspection, not claimed as a documented stable API.
