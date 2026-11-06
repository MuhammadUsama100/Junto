# Junto `.agent` schema, version 1

Records use `.md` files with **JSON frontmatter**, a safe YAML 1.2 subset, between `---` lines. JSON contains the canonical machine-readable data; the body is a generated human-readable view. Edit source drafts/review JSON before saving. Editing only a committed Markdown body does not change the canonical record.

```text
.agent/
  config.json
  .gitignore
  features/<feature-id>/feature.md
  users/<user-id>/profile.md
  users/<user-id>/sessions/<session-id>.md
  users/<user-id>/features/<feature-id>/contributions/<contribution-id>.md
  .local/                    # ignored imports, previews, caches and pending lineage
  handoffs/                  # ignored local selected-context exports
```

Every record requires `schema_version: 1` and a `kind`. Unknown fields are retained. Unsupported versions, malformed JSON, unsafe identifiers/paths and duplicate record identities produce diagnostics; unrelated valid history remains readable. Symbolic links in history paths are rejected.

## Identity and attribution

Profiles contain `user_id`, `display_name`, `color` (`#RRGGBB`) and `aliases`. IDs are independent of names. Features contain `feature_id`, `title`, `description` and `created_at`. UUIDs are generated locally.

Session records contain:

- `session_id`, original `author_id`, `agent`, optional model;
- `completeness`: `complete`, `partial` or `compacted`;
- import `source` adapter, source **basename**, content fingerprint;
- ordered `messages`, available `tool_events`, `inherited_context`, `imported_at`.

Each message has a stable `message_id`, `role`, `text`, source `ordinal`, content `fingerprint`, optional timestamp/model/native source ID, and tool references. Native Claude UUIDs and supported native message IDs are retained. Missing IDs derive from session, source ordinal and content fingerprint; append-only imports preserve them. If a source rewrites earlier content without stable IDs, Junto rejects replacement of an existing saved session instead of guessing.

Tool events identify tool name, visible detail, optional path/message references and evidence kind. A tool invocation is available historical evidence, not proof of successful code authorship. Claude tool results retain the tool role.

Inherited context is separate from newly imported messages:

```json
{
  "feature_id": "shared-feature",
  "contribution_ids": ["parent-a", "parent-b"],
  "handoff_id": "originating-handoff"
}
```

## Contributions

Required canonical fields:

```json
{
  "schema_version": 1,
  "kind": "contribution",
  "contribution_id": "unique-contribution",
  "feature_id": "shared-feature",
  "author_id": "stable-user",
  "parent_contribution_ids": ["parent-a", "parent-b"],
  "session_refs": ["source-session"],
  "message_refs": [{"session_id": "source-session", "message_id": "source-message"}],
  "base_revision": "base-commit-or-unborn",
  "staged_fingerprint": "sha256-of-base-and-code-index",
  "code_anchors": [],
  "created_at": "2026-01-01T10:00:00Z",
  "association_status": "reviewed",
  "summary": {
    "goal": "The goal",
    "changes": "This contributor's changes",
    "decisions": ["Retained/superseded/new decisions, explicitly described"],
    "rejected": [],
    "tests": [{"text": "Agent reported passing tests", "evidence": "reported"}],
    "remaining": []
  }
}
```

`handoff_id` is optional. `association_status` may also be `uncertain`. Test evidence is `reported` or `observed`; Junto does not automatically run project tests.

The canonical summary generates body sections for goal, changes, decisions, rejected approaches, tests, remaining work, message references and source sessions. Original transcript messages stay in session records. Many messages and sessions can belong to multiple features without copying their authorship.

Each contribution is a distinct append-oriented file. Reusing an existing contribution ID with different content is rejected. Parent IDs represent actual loaded baselines, including siblings and merges; timestamps do not imply ancestry.

## Code anchors and revisions

Anchors contain repository-relative `path`, staged `blob` identity, optional `base_blob`, `start_line`, `end_line`, old range, `kind` (`inserted`, `modified`, `deleted`), source `content`, nearby `before`/`after`, content fingerprint, optional symbol and association evidence.

Line ranges are one-based and inclusive. For deleted ranges, the content/blob comes from the base revision. Changes are derived from `git diff --cached --unified=0`; working-tree text is never substituted for the staged snapshot.

Current mapping is derived locally:

- **exact:** unique content remains at the original range;
- **moved:** unique content or uniquely matching neighboring content moved within the file;
- **historical:** content changed, was deleted, or the path is absent;
- **unresolved:** several equally plausible matches remain.

File renames currently fall back to historical presentation. Symbol-based AST mapping and semantic similarity are not implemented. Historical records include their source range content even if the corresponding staged blob is no longer reachable after a squash/clone.

A record cannot contain the final SHA of the commit that contains it. Commit associations are rebuilt with Git path history (`--all --diff-filter=A`) using the unique contribution path. Multiple results after cherry-picks are retained; they are not collapsed into a fabricated single commit. The record's presence in HEAD determines checkout inclusion.

## Local state

`.agent/.local/` contains import drafts, group suggestions, reviewed preparation manifests, provider caches keyed by input fingerprint, archived discarded preparations and continuation selections. These are disposable except for unfinished local work; they are not needed to read committed history after a clone.

Handoffs have unique UUID filenames, selected feature/contribution IDs, source revisions, summaries, selected chat, original authorship, inherited context, outstanding tasks and loading instructions. They contain all selected text without truncation. CLI commands contain only the generated handoff path and a fixed prompt, correctly quoted for the configured shell.

An index is rebuilt from the Markdown records. No committed database or generated global contribution list is required.
