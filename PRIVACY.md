# Junto privacy

Junto is maintained by **Muhammad Usama, Researcher / Engineer**. Contact: [usamamuhammad100@gmail.com](mailto:usamamuhammad100@gmail.com).

## Local capture

In trusted workspaces, Junto reads supported Codex and Claude Code transcript files matching the open project. Captured conversation snapshots and captured-chat continuation files are stored in private VS Code workspace storage on the extension host. This can be your local machine, a remote SSH host, WSL, or a container.

Capture does not read authentication files, call an AI service, or send conversations to a Junto server. Junto has no hosted backend or telemetry. Set `junto.capture.enabled` to `false` to stop future scans; this does not erase existing snapshots or native agent logs.

## Explicit sharing

Import and review drafts and shared-history handoff files live under the repository's ignored `.agent/.local/` directory. When you review and prepare shared history, selected source sessions and contribution metadata are written into `.agent/users/` and `.agent/features/`. Committing and pushing these files shares them with people who can access that Git repository. Git can retain earlier versions after a later deletion.

Continuing a captured conversation creates a local text file and copies a reference prompt to the clipboard. Junto can request that an installed agent open a new chat and attach or reference that file. The destination agent and its provider handle any context you subsequently submit under their own terms and data policies.

## Optional AI suggestions

AI grouping and summaries are optional. Junto asks before sending selected conversation text, tool events, and staged code anchors to `https://api.openai.com/v1/responses`. Requests set `store: false`; the provider's account policies still apply. Successful validated results are cached locally. The API key is stored using VS Code SecretStorage.

## Your controls

You can disable automatic capture, choose machine-local source directories, review and redact imported material before sharing, and use manual grouping without a model provider. Review generated context before submitting it to another agent. Uninstalling the extension is not a promise that VS Code, Git, or your agents delete their stored data.
