# Validation · Junto

## 0.3.0

Validated on 2026-11-05 (America/Los_Angeles), Linux / Node 24.13.0 / VS Code 1.96.4.

- Type checking and linting passed.
- `npm test`: **37 passed, 0 failed, 0 skipped**. Six new tests cover safe Markdown, folded host context, repeated messages, complete private text export, command ordering, Claude version gating and fallbacks.
- Build passed; final bundle fingerprint retained for the VSIX check.
- Real webview driver passed: rendered Markdown, folded environment context, manual refresh, no-change feedback, automatic polling updates, private text-file creation/opening, copied-reference fallback and restoration after returning to the chat. The file was checked for the latest messages and full folded context.
- Final isolated extension-host suite passed: startup without configuration, Codex/Claude capture, code links, logs, growing transcripts, shared-history card and clipboard fallback.
- A clean dark-mode screenshot was visually reviewed (`captured-chat.png`).

The optional real-webview driver is `tests/browser/captured.mjs`. It requires Playwright Core (or an absolute module path via `JUNTO_PLAYWRIGHT_MODULE`). Set `JUNTO_UI_BROWSER_CHECK` to a fresh temporary directory for `npm run test:host`, then pass the isolated host’s emitted DevTools websocket URL and that directory to the driver. The host deliberately waits for its result. Never connect this driver to an existing editor: it clicks controls and appends synthetic fixture messages.

Agent command handlers were inspected read-only in Codex 26.1007.21434 and Claude Code 2.1.318. Codex new-chat/file-reference commands are listed in the official IDE documentation. Claude draft-prefill arguments are implementation-derived and gated to that exact inspected version. Dispatch is tested with fakes; agent command completion does not provide an attachment acknowledgement. No live agent/account flow or paid call was tested.

Initial browser attempts exposed a polling race in a test assertion and notification overlays covering the test button; the harness now accepts an already-imported append and suppresses notifications only in its disposable profile. The existing shared-card check needed a longer timeout under the low-priority load.

All tests use disposable data and low CPU/IO priority. Existing editor/agent processes, credentials, source transcripts, watcher limits, and the user’s example repository remain untouched.

## Previous release: 0.2.0

The reported regression was real: v0.1 had no automatic conversation capture and activated automatically only when saved Junto configuration existed. Its manual-import tests could pass while a normal AI coding session showed no history.

Validated on **2026-11-05** with the same Linux/Node/VS Code versions listed in the previous-release record below.

| Check | Actual outcome |
| --- | --- |
| Final `npm run typecheck` | Passed, exit 0 |
| Final `npm run lint` | Passed, exit 0 |
| `npm test` | **31 passed, 0 failed, 0 skipped** |
| Final capture-only regression run | **7 passed, 0 failed**, including six agent/auth-route fixtures |
| `npm run build` | Passed; bundled extension and source map generated |
| Isolated VS Code host | Passed: automatic activation without `.agent`, Codex/Claude capture, uncommitted login CodeLens, captured chat card, growing logs, logs command, existing shared-history CodeLens/card, clipboard fallback |
| `npm run package` | Passed; local `junto-0.2.0.vsix` produced with VSCE |
| VSIX installation in a disposable profile | Passed; VS Code 1.96.4 reported `junto-local.junto@0.2.0`; bundled entrypoint verified |

The runtime bundle in the package matches the bundle exercised by the final host tests. Windows path-casing comparison was also checked with Node's Windows path implementation; a Windows editor host was not exercised.

The stricter startup test waits for a captured conversation **without executing Enable, Import, Prepare, Commit, or Scan**. Native source fixtures live in temporary `CODEX_HOME` and `CLAUDE_CONFIG_DIR` directories. A Codex fixture identifies the VS Code client and Bedrock provider; a Claude fixture includes an absolute edit destination and a Bedrock-style model ID. Their login code is uncommitted. Existing shared Git history is restored later in the test to verify the earlier workflow as well.

The source suite checks both agents with API/subscription/Bedrock format variants, appended messages and incomplete tails, stable IDs, concurrent scan coalescing, unchanged-file caching, persistence across a reload, unrelated projects, same-repository subdirectories, nested repositories, symlinks, missing workspace metadata, malformed JSONL, oversized files, explicit directory overrides, and unique code-text mapping. Source bytes and modification times remain unchanged. Capture creates no files in the project.

No live agent session, authentication flow, or paid provider call was started. The optional OpenAI summary provider uses fixture HTTP contract tests. Source-format fields in existing local Codex and Claude logs were inspected read-only; this does not certify every installed agent version or every authentication setup.

All build/test processes ran at low CPU priority. The editor had a new virtual display, disposable user profile, extension directory, and test repository. The sandbox initially blocked the display socket; the isolated display was rerun with the required permission. The machine's existing inotify limit was exhausted (`ENOSPC`), and was left unchanged. **Polling-based capture passed despite that limit**. Automatic watcher delivery for older shared `.agent` records remains unverified here; explicit rebuilding passed.

Individual capture sources above 32 MB are reported rather than truncated, and arbitrary shell writes do not produce automatic code-range attribution. Browser/direct API clients without native transcripts require explicit import.

## Previous release: 0.1.0

Validated on **2026-11-05**, on Linux with Node.js **24.13.0**, npm **11.6.2**, Git **2.34.1**, TypeScript **5.9.3**, and an isolated VS Code **1.96.4** build. External agent and paid provider calls were not used.

| Check | Actual outcome |
| --- | --- |
| Dependency installation | Passed; local project dependencies and lockfile produced |
| `tsc --noEmit` (`npm run typecheck`) | Passed, exit 0 |
| `eslint src tests scripts` (`npm run lint`) | Passed, exit 0 |
| `npm test` | **24 passed, 0 failed, 0 skipped** |
| `npm run build` | Passed; bundled extension and source map generated |
| `npm run demo` | Passed; two real local commits, Codex/Claude fixture sessions and parent lineage |
| `npm run test:host` | Passed, exit 0, using a new virtual display and disposable VS Code profile |
| `npm run package` | Passed; local `junto-0.1.0.vsix` produced with VSCE |
| VSIX install in isolated VS Code 1.96.4 profile | Passed; installer reported success and listed `junto-local.junto@0.1.0`; bundled entrypoint verified |

The host suite verified extension discovery and activation, command registration, CodeLens on committed history, opening the feature webview, actual VS Code clipboard operations, and dispatch to a registered fixture focus command. It did **not** invoke an installed Codex/Claude extension, exercise automatic prompt insertion, or run a paid model session.

The Git suite verified partial staging, multiple features in one commit, fresh-clone reconstruction, second-contributor continuation, sibling/merge parents, linked worktrees, deleted ranges, stale preparations, unreviewed staged metadata, preserved hooks, failing hooks, and detection of a hook that changes the actual commit.

The final test runner compiles the suites and runs `node:test` in the same process. Initial child-process reporting showed only file-level results, which were not accepted as scenario-level verification.

An initial editor assertion ran before the webview tab event; the test now waits for that event. Another run exceeded a four-minute startup limit at low priority; the final run passed with a longer allowance. The host emitted `ENOSPC` file-watcher warnings because its existing inotify limit was full. System limits and existing processes were left unchanged. **Automatic filesystem-watcher delivery remains unverified in this environment**; explicit index rebuilding and editor presentation passed.

## Reproduce

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm run test:host
npm run package
```

The tests use synthetic transcripts and temporary Git repositories. The shell integration test invokes only a fake CLI that records arguments. Host tests use a separate VS Code profile, extension directory and demo checkout. Nothing requires, restarts, or accesses a running agent process.

## Coverage

- A–C: native-format source normalization, three-topic segmentation, shared message references.
- D–I: multiple feature records, partial staging, manual attribution, fresh clone, source-independent reading, different-agent second-user continuation.
- J–P: N contributors, bounded stripes, branching/merge parents, mapping ambiguity, deleted sources, selected/full context and inherited lineage.
- Q–U: actual dispatched operations determine success state; clipboard fallback, missing extension and independent CLI detection.
- V–Z: path/quote/Unicode safety, historical shell syntax as data, large contexts, import/provider/Git failures and existing hooks.

External-version support and limits are detailed in [CAPABILITIES.md](CAPABILITIES.md). Fixture tests establish local behavior, not live Codex/Claude interoperability.
