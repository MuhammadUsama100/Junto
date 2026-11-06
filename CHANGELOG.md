# Changelog

## 0.3.2

- Add the project's GitHub repository and issue links, with README links and screenshots prepared for Marketplace URL rewriting.
- Exclude example workspaces, local conversation data, environment files, and release artifacts from Git.
- Add a recreation of the owner's logo preview under `assets`, with a matching Marketplace icon and activity-bar mark.

## 0.3.1

- Prepare the public Marketplace listing with author information, a free pricing label, support details, and a privacy statement.
- Credit Muhammad Usama as the copyright holder under the MIT License.
- Make build source paths independent of the local dependency symlink and exclude local logs and configuration from the extension package.

## 0.3.0

- Redesigned captured chats with rendered Markdown, compact file links, local times, folded environment/tool details, and clear continuation controls.
- Refresh reports progress, errors and no-change results; open conversations update automatically after scans. Source scans no longer share the history-review busy lock.
- Continue a local capture in a new Codex or Claude chat using a private full-transcript `.txt` file. Codex file command and version-checked Claude draft prefill have clipboard fallbacks; no prompt is submitted.


## 0.2.0

Normal Codex and Claude Code chats now appear automatically in trusted project folders, before importing, staging, or committing. Reads native local transcripts independently of API, subscription, or Bedrock authentication. Adds persistent private chat views, supported edit links and local code markers, bounded polling, source-directory settings, a capture status item, Show Logs, Capture Diagnostics, and an original-log locator. Existing reviewed sharing and Git workflows remain available.

Tests cover growing logs, reloads, project isolation, unsupported/oversized sources, six agent/route fixtures, and editor activation/capture without `.agent` configuration. No live agent or paid provider calls are made by capture or its tests.

## 0.1.0

Initial local preview: repository-backed conversation records, reviewed staged-code contributions, contributor stripes and feature cards, branching continuation lineage, optional provider grouping, and portable Codex/Claude context handoffs.
