# System Prompt Implementation Plan

> This plan maps the requirements in `../specs/2026-11-25-system-prompt-requirements.en.md` to concrete files and verification steps. It is ordered so that cache/correctness issues are fixed before wording polish.

## 1. Current code map

| Concern | Current location | Notes |
|---|---|---|
| System prompt text | `apps/agent-host/src/coding-system-prompt.ts` | `buildCodingSystemPrompt(mode, planMode, subagents, knowledgeEnabled)` |
| Prompt assembly | `apps/agent-host/src/coding-service.ts` | Calls `openHostSession` with `systemPrompt`, `dynamicSuffix`, `contextSuffix` |
| Tool descriptions | `packages/agent-host/src/coding-tools.ts` | Mostly Chinese one-line descriptions |
| Context sections | `apps/agent-host/src/coding-messages.ts` | Maps `project_context`, `runtime_context`, `skills`, `time_context` into message context injections |
| Pi prompt composition | `packages/runtime-pi/src/session.ts` | Uses `appendSystemPrompt` for `dynamicSuffix` when resources are absent |
| Prompt tests | `apps/agent-host/tests/coding-system-prompt.test.ts` | Current coverage is limited |

## 2. Phase 0 — baseline measurement

Before editing:

1. Capture the current prompt for each mode/knowledge/subagent combination.
2. Record:
   - prompt tokens by section (system, tools, context);
   - first-token latency;
   - prompt-cache hit rate if the provider exposes it;
   - a small evaluation set of representative tasks.
3. Store the baseline in an evaluation output directory (not in docs; use the evaluation harness).

Representative tasks:

- A simple read/explain request.
- A one-file edit plus a test.
- A multi-file edit with a failing test.
- A missing-information request requiring one question.
- An MCU knowledge question that should use a `kb-*` skill.
- A compile/flash/debug request that should use `workflow`/`embeddedskills`.
- Permission-mode behavior: read-only vs workspace-write vs danger-full-access.

## 3. Phase 1 — P0 changes

### 3.1 `coding-system-prompt.ts`

Target shape:

```text
<role>
  identity and scope
</role>

<task_loop>
  understand/evidence -> plan -> edit -> verify -> report
</task_loop>

<tool_policy>
  dedicated tools, evidence handling, permission notes
</tool_policy>

<knowledge_policy>
  one routing sentence: kb-* / mcu-peripheral-config -> mcu_knowledge
</knowledge_policy>

<output_policy>
  user language, concision, file_path:line_number, blockers
</output_policy>
```

Changes:

- Extract `buildStaticSystemPrompt()` returning the stable policy text.
- Keep `buildDynamicSuffix()` separate for mode/permission/knowledge/tool-environment notes.
- Remove the three long MCU paragraphs from `coding-system-prompt.ts`; move them to `mcu-peripheral-config` and project `kb-*` Skill files.
- Add the task SOP and stop/ask conditions.
- Add the output-language rule: reply in user's language; preserve code/paths/commands/errors.
- Add output style: conclusion first; `file_path:line_number`; no narration before tool calls.

### 3.2 `coding-tools.ts`

- Rewrite the high-risk tool descriptions in English (or the chosen technical language):
  - `exec_command`: single executable + args; cwd; timeout; background; output reading.
  - `edit_file`: read first; unique oldText; preserve concurrent edits.
  - `write_file`: create vs overwrite.
  - `read_file` / `search_files` / `find_files`: range/limit/failure semantics.
  - `todo_write` / `todo_read`: use only during implementation.
- Remove duplicated rules from the system prompt when the tool description is the better home.
- Add short parameter examples where they prevent misuse.

### 3.3 `coding-service.ts` / `session.ts` / `coding-messages.ts`

- Verify whether `dynamicSuffix` and `time_context` are inside the static prefix.
- If yes, move them to a trailing `user`/status context message.
- Keep `runtime_context` static values (platform/workspace/model) only if they are stable for the session; otherwise move them to the tail.
- Ensure `contextSuffix` (active goal/plan) is appended after the static prefix.

### 3.4 Tests

Add to `apps/agent-host/tests/coding-system-prompt.test.ts`:

- Snapshot for each `mode` × `knowledgeEnabled` × `subagents` combination.
- Byte-identical repeat build test.
- Assert that knowledge-off prompt contains no `mcu_knowledge`/`kb-*` sentences.
- Assert that knowledge-on prompt contains exactly one routing sentence, not the full procedure.
- Assert that tool descriptions and system prompt use the same technical language (regex heuristic or fixture check).

## 4. Phase 2 — P1 quality

### 4.1 Skill descriptions

Files: `apps/agent-host/resources/embeddedskills/*/SKILL.md`, `apps/agent-host/resources/knowledge-skills/*/SKILL.md`, project `.agent/kb-*`.

Pattern:

```text
description: Use when ... Do not use when ... Instead use ...
```

Add counterexamples where real sessions failed, e.g.:

- `eide`: legacy `.eide/eide.json` or no `eide.yml` → use `makefile` or `gcc`; do not hand-roll `make`.
- `workflow`: compile-only → `references/session-build.md`; multi-stage → `references/execute.md`.

### 4.2 Fixed few-shot

Add only if evaluation shows a specific failure. Use 2-3 examples in the static prompt or a Skill, never a dynamic retriever.

### 4.3 Status bar

Add a code-generated trailing status message:

```text
<agent_status>
  goal: ...
  changed_files: ...
  checks: ...
  unresolved: ...
  todo: ...
</agent_status>
```

Rules:

- generated by code, not by the model;
- appended at the tail;
- replaced or explicitly ordered by recency;
- never used as a replacement for raw evidence when an uncomputed dimension matters.

### 4.4 Prompt-cache invariants

- Record the static prefix hash for each supported variant.
- Assert that only the dynamic suffix changes within a session.
- Instrument prompt-cache hit rate in the evaluation harness if the provider exposes it.

## 5. Phase 3 — P2 hardening

| Item | Action |
|---|---|
| Evaluation baseline | Add prompt evaluation cases and a small runner; compare old/new prompt. |
| Prompt versioning | Add a short changelog near the prompt code or in the evaluation record; every change includes rationale and diff summary. |
| Prompt injection fixtures | Keep/expand existing `<untrusted-data>` marker tests; ensure skill documents cannot self-authorize. |
| Token budget | Track system prompt tokens by section; set a soft budget and review regressions. |
| Language A/B | Compare English technical prompt vs Chinese technical prompt on tool-call correctness and cache metrics for the target model. |

## 6. Acceptance metrics

| Metric | Baseline required | Target |
|---|---|---|
| Tool-call correctness on representative tasks | measured | no regression; improvement for high-risk tools |
| Task success rate | measured | no regression |
| Knowledge/Skill routing accuracy | measured | measurable improvement for MCU tasks |
| Prompt tokens (system + tools) | measured | reduce by removing duplicated rules; no increase without reason |
| First-token latency | measured | no regression; ideally improve via cache |
| Prompt-cache hit rate | measured if available | improve or maintain |
| Protocol/schema conformance | existing tests | pass |

## 7. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Moving dynamic data to tail changes model attention | A/B test; keep a status bar; verify task success and latency |
| Prompt rewrite regresses tool calling | Snapshot tests + evaluation set; ship behind a setting if needed |
| Skill descriptions become too verbose | Keep descriptions short; move detail to Skill body/reference |
| English technical layer harms Chinese user experience | Output rule forces Chinese replies; evaluate answer quality separately |
| Too many conditional variants | Limit variants; move binary session conditions to dynamic suffix |

## 8. Definition of done

- All P0 requirements implemented and covered by tests.
- P1 items merged only after evaluation evidence.
- `pnpm typecheck`, `pnpm lint`, `pnpm test` pass; relevant prompt tests pass.
- No new global “must use skill” rules.
- The prompt change note lists files, tests, metrics, and any remaining risk.
