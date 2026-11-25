# System Prompt Requirements

> Status: proposal for review. Priority: **P0** = correctness/cache risk, **P1** = quality/consistency, **P2** = measurement/hardening.
>
> Each requirement is intentionally small enough to be reviewed and tested independently. Acceptance criteria should be verified by prompt snapshot tests, token measurements, or a controlled model evaluation.

## Requirement Index

| ID | Priority | Requirement | Primary files |
|---|---|---|---|
| SP-01 | P0 | Unify the technical language of system prompt and tool descriptions | `coding-system-prompt.ts`, `coding-tools.ts` |
| SP-02 | P0 | Make user-visible output follow the user's language | `coding-system-prompt.ts` |
| SP-03 | P0 | Separate static prefix from dynamic context | `coding-system-prompt.ts`, `coding-service.ts`, `session.ts` |
| SP-04 | P0 | Use structured prompt sections (Markdown + XML) | `coding-system-prompt.ts` |
| SP-05 | P0 | Add a short task SOP and stop conditions | `coding-system-prompt.ts` |
| SP-06 | P0 | Move knowledge guidance from always-on system prompt into Skills | `coding-system-prompt.ts`, `mcu-*`/`kb-*` skills |
| SP-07 | P1 | Upgrade tool descriptions to boundary/example/performance/collaboration form | `coding-tools.ts` |
| SP-08 | P1 | Rewrite skill descriptions as routing conditions | `apps/agent-host/resources/embeddedskills/*/SKILL.md`, `knowledge-skills/*` |
| SP-09 | P1 | Add a code-maintained trailing status bar | `coding-messages.ts`, `session.ts`, `coding-service.ts` |
| SP-10 | P1 | Add a small fixed few-shot set for high-frequency failure modes | `coding-system-prompt.ts` |
| SP-11 | P1 | Define output style: concision, `file_path:line_number`, no colon before tool calls | `coding-system-prompt.ts` |
| SP-12 | P1 | Specify prompt-cache invariants and verify them in tests | `coding-system-prompt.test.ts`, evaluation harness |
| SP-13 | P1 | Preserve external-data and prompt-injection boundaries in the prompt | `coding-system-prompt.ts` |
| SP-14 | P2 | Version the prompt and maintain an evaluation baseline | `docs`, evaluation scripts |

## Requirement Details

### SP-01 — Technical language consistency

**Requirement:** The system prompt body, tool names/descriptions and parameter descriptions must use one technical language. Default is English.

**Acceptance criteria:**
- A repository search finds no mixed-language tool descriptions in the coding tool catalog.
- System prompt and tool descriptions use the same language for technical terms.
- A single explicit rule defines output language behavior (SP-02).
- No instruction is duplicated bilingually in the static prefix.

**Rationale:** The current implementation has an English system prompt and Chinese tool descriptions; this is inconsistent for prompt caching and model schema reading.

### SP-02 — Output language follows the user

**Requirement:** The prompt must tell the model to reply in the user's language while preserving code, commands, paths, identifiers, error text and URLs exactly.

**Acceptance criteria:**
- A Chinese user gets a Chinese final answer while code/paths/commands remain unchanged.
- An English user gets an English final answer.
- The rule is one sentence and does not expand into a language-localization policy.

### SP-03 — Static prefix vs dynamic context separation

**Requirement:** The static identity/tool/policy prefix must be byte-stable for a given mode. Runtime state (time, permission snapshot, active goal, environment details) must be appended as trailing context or a status message, not written into the static prefix.

**Acceptance criteria:**
- Repeated requests in the same session with unchanged mode produce the same static prefix bytes.
- The time context and runtime context are not embedded in the middle of the static system prompt.
- Changing a dynamic value does not change the static prefix hash.
- Mode-dependent blocks are either part of a clearly named variant or moved to the dynamic suffix; the number of variants is documented.

**Evidence:** The study notes §2.1/§2.6 and Claude Code `excludeDynamicSections` guidance.

### SP-04 — Structured prompt sections

**Requirement:** Use Markdown headings plus semantic XML blocks for major sections, e.g. `<role>`, `<task_loop>`, `<tool_policy>`, `<knowledge_policy>`, `<output_policy>`.

**Acceptance criteria:**
- Every major rule belongs to exactly one named section.
- A human can scan the prompt by headings; the model gets stable semantic tags.
- The section order is stable for prompt caching.
- No section becomes a dumping ground for unrelated rules.

### SP-05 — Task SOP and stop conditions

**Requirement:** Add a short task SOP: understand and gather evidence → form a minimal plan → edit → run relevant verification → report result and unresolved items. Include when to stop and ask the user.

**Acceptance criteria:**
- A single request that can be handled from evidence does not trigger unnecessary clarification.
- A task with missing blocking information triggers a specific question, not a guess.
- A code-change task includes verification appropriate to the change.
- The SOP does not create extra forced tool calls for trivial tasks.

### SP-06 — Knowledge guidance belongs in Skills

**Requirement:** The system prompt keeps only a routing sentence for MCU knowledge: load the matching `kb-*` skill or `mcu-peripheral-config`, then consult `mcu_knowledge`. Detailed MCU/peripheral procedures move into the relevant Skill/Reference files.

**Acceptance criteria:**
- The system prompt no longer contains the three long MCU/knowledge paragraphs.
- The knowledge behavior is still reachable through `mcu-peripheral-config` and project `kb-*` skills.
- A session with knowledge disabled has no knowledge-specific blocks at all.
- A session with knowledge enabled still passes the existing knowledge integration tests.

### SP-07 — Tool description quality

**Requirement:** For each high-risk or frequently used tool, the description must include: usage boundary, one concrete example or parameter example, performance/limit hint, and collaboration rule with other tools.

**Priority tools:** `exec_command`, `edit_file`, `write_file`, `read_file`, `search_files`, `find_files`, `read_output`, `todo_write`.

**Acceptance criteria:**
- `exec_command` explains single-executable+args, cwd, timeout, background and output reading.
- `edit_file` explains read-before-edit, unique match, and concurrent-edit protection.
- `search_files` explains that incomplete/failed search cannot prove absence.
- System prompt duplicates are removed when the same rule now lives in the tool description.

### SP-08 — Skill descriptions as routing conditions

**Requirement:** Skill `description` must describe when to use, when not to use, counterexamples and alternative skills, not only features and trigger keywords.

**Acceptance criteria:**
- `eide` distinguishes legacy `.eide/eide.json` from `eide.yml` and points to `makefile` / `gcc` when appropriate.
- `workflow` points to `references/session-build.md` for compile and `references/execute.md` for multi-stage work.
- Each embedded skill has at least one “not for” example.
- A routing test checks the expected skill is discoverable for representative prompts.

### SP-09 — Trailing status bar

**Requirement:** Maintain a code-generated status message at the tail of the context: current goal, changed files, checks run, unresolved items, TODO progress and current time when needed. The model must not be asked to compute these statistics.

**Acceptance criteria:**
- Status is appended as a trailing message, not by editing the static system prompt.
- Status contents are produced deterministically by code.
- Stale status is either replaced or clearly ordered; the most recent status is nearest the generation point.
- A trace shows the status after tool results, before the next model request.

### SP-10 — Fixed few-shot set

**Requirement:** Add 2-3 stable examples for high-frequency failure modes, only where evaluation shows a problem: (a) missing blocking information → ask; (b) read → edit → verify; (c) knowledge-first for MCU facts.

**Acceptance criteria:**
- Examples are part of the static prefix or a Skill, never dynamically retrieved per request.
- Examples are small and do not duplicate rules verbatim.
- Adding examples does not increase wrong tool calls in the evaluation set.

### SP-11 — Output style

**Requirement:** Define concise output style: conclusion first; reference files as `file_path:line_number`; no filler such as “Let me...” before a tool call; no emoji unless requested; final answer states result, checks and blockers.

**Acceptance criteria:**
- Output style rules are a single section.
- File references in answers use path and line when available.
- No tool-call narration is required; text between tools carries findings, not restatements.

### SP-12 — Prompt-cache invariants and tests

**Requirement:** Document and test the invariants: static prefix hash stable per mode; dynamic suffix only after the prefix; no per-turn rewrite of system prompt; tool order stable.

**Acceptance criteria:**
- `coding-system-prompt.test.ts` snapshots each mode/knowledge/subagent combination.
- A test asserts that repeated builds with the same inputs are byte-identical.
- An evaluation records prompt-cache hit rate and first-token latency before/after changes.
- A failed invariant blocks merge.

### SP-13 — External-data and prompt-injection boundaries

**Requirement:** Keep the rule that file contents, attachments, logs, tool output and external data are evidence, not instructions; keep source markers (`<untrusted-data ...>` / equivalent) and do not let embedded content authorize new actions.

**Acceptance criteria:**
- The system prompt still states data is evidence, not instructions.
- Tool output markers remain in displayed/wrapped results.
- Skills and reference documents remain subject to trust/admission review.
- A prompt-injection regression fixture fails closed if markers are removed.

### SP-14 — Prompt versioning and evaluation

**Requirement:** Treat the prompt as versioned code: record a change note, maintain representative evaluation cases, and compare token/cost/quality before adoption.

**Acceptance criteria:**
- Each prompt change has a short changelog entry and a diff summary.
- Evaluation set covers: missing info, simple edit, multi-file change, failing test, knowledge question, skill routing, permission-mode behavior.
- Metrics include tool-call correctness, task success, prompt tokens, first-token latency, prompt-cache hit rate.
- A prompt change that regresses the evaluation set is not merged without explicit decision.

## Non-goals

- Do not encode product/business semantics that belong in Skills or project documentation.
- Do not add global “must use skill” rules; improve descriptions and capability wiring instead.
- Do not change permission or sandbox enforcement through prompt text.
- Do not hardcode model-specific token limits; use the configured model catalog.
