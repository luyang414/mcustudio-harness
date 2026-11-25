# System Prompt Notes

> Scope: design notes for the McuStudio Harness coding agent system prompt. This is a design reference, not a requirement list; requirements are in `2026-11-25-system-prompt-requirements.en.md`.

## 1. Language choice

### Recommendation

| Layer | Recommended language | Reason |
|---|---|---|
| System prompt body | **English** | Code, errors, package names, paths, API docs and Stack Overflow are English-dominant. Claude Code and Codex base prompts are English. English also keeps the technical prefix consistent. |
| Tool definitions and parameter descriptions | **English** | Tool schemas live in the static prefix and share the prompt cache with the system prompt. Mixing Chinese tool text with an English system prompt adds token and semantic noise. |
| User-visible reply | **User's language** | Add one explicit rule: reply in the user's language; preserve code, commands, paths, identifiers, error text and URLs verbatim. |
| Reasoning language | Do not force, unless evaluation shows a reason | Some models reason in a different language than the answer. Forcing language can have side effects; prompt-cache locality usually favors keeping the technical prefix in one language. |

### Current problem

The current implementation is mixed:

- `apps/agent-host/src/coding-system-prompt.ts` is English.
- `packages/agent-host/src/coding-tools.ts` has many Chinese tool descriptions.
- Output language is controlled by the English sentence `Communicate in the user's language`.

Mixed technical language is worse than either consistent choice: tokenization, tool-schema reading and prompt-cache reuse all become less predictable. Prefer one language for the technical layer. If the product is Chinese-only and the model is Chinese-optimized, a fully Chinese technical layer can be evaluated, but do not mix.

### Decision rule

1. Default: English technical layer + output follows user language.
2. Only switch the whole technical layer to Chinese after an A/B evaluation shows better tool-call correctness, schema conformance and instruction following for the target model.
3. Never bilingual-duplicate the same instruction in the static prefix.

## 2. What Claude Code does

Based on public third-party reconstructions, Claude Code assembles its system prompt from stable blocks:

1. Identity and goal.
2. `# System`: output display, permission mode, meaning of system tags.
3. `# Doing tasks`: task policy and scope discipline.
4. `# Executing actions with care`: when to confirm risky or shared-state actions.
5. `# Using your tools`: use dedicated tools instead of shell commands where possible.
6. `# Tone and style`: concise replies, no emoji unless asked, `file_path:line_number` references.
7. `# Output efficiency`: short output.
8. Session-specific blocks: guidance for the available tools, auto memory, and environment (working directory, OS, model, language).

Techniques worth borrowing:

- **Static prefix vs session-specific suffix.** The fixed identity and tool rules stay stable; environment and session details change.
- **Dynamic sections can move out of the system prompt.** Claude's SDK documents `excludeDynamicSections`, which moves per-user context (memory path, working directory, platform, shell, OS) into the first user message and keeps the system prompt static for cross-user prompt-cache sharing. See [Claude Agent SDK docs](https://code.claude.com/docs/zh-CN/agent-sdk/modifying-system-prompts#decide-on-a-starting-point).
- **Tool discipline.** Prefer Read/Edit/Write/Glob/Grep over `cat`/`sed`/`grep`/`find`; read before editing; do not fix unrelated bugs; do not repeat a rejected tool call.
- **Conditional system reminders.** Claude Code uses many small conditional prompt fragments rather than one monolithic prompt; the prompt is versioned and its token counts are tracked. See [Piebald archive](https://github.com/piebald-ai/claude-code-system-prompts).
- **Skills as a separate layer.** The skill catalog is visible at runtime; the full Skill body is loaded on demand.

See also [Tencent Cloud analysis](https://cloud.tencent.com.cn/developer/article/2701872?policyId=1003) and [labuladong guide](https://labuladong.online/zh/interview/agent/system-prompt/).

## 3. What Codex does

- The base prompt is [base_instructions/default.md](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/prompts/base_instructions/default.md?plain=1); the identity is a terminal-based coding assistant.
- Project instructions are discovered through an `AGENTS.md` hierarchy: `AGENTS.override.md` > `AGENTS.md` > configured fallback files, concatenated from the Git root toward the current directory. See [open-docs](https://github.com/bgauryy/open-docs/blob/main/docs/codex_cli/05-system-prompts.md).
- Approval mode changes behavior: in `never`/`on-failure`, proactive tests and lint are acceptable; in `untrusted`/`on-request`, expensive validation should wait for the user.
- Git rules are explicit: do not create new branches, use Git to commit, fix pre-commit failures, check status afterwards.
- Testing philosophy: start with the nearest tests, widen with confidence; do not add tests to repositories that have no tests; do not fix unrelated bugs.
- The main prompt can be overridden by `experimental_instructions_file`; review and compaction prompts are separate from the main prompt.
- Codex supports `tool_search` / deferred tool loading: keep the static tool list small and load full schemas on demand.

## 4. Techniques from *Context Engineering*

The study notes converge on ten rules. The prompt-relevant ones are:

| Technique | What it means | Why it matters |
|---|---|---|
| Static prefix + dynamic suffix | Keep system and tools byte-stable; append changing data at the end | Prompt-cache hits and stable latency |
| Standard API message format | Never hand-build `USER: ... ASSISTANT: ...` strings | Chat Template expects structured roles |
| Markdown + XML structure | Markdown for human hierarchy; XML tags for model-recognizable semantic blocks | Better instruction following than a wall of prose |
| SOP over rule piles | Use a short workflow with entry, steps and exit conditions | Avoids contradictory or orphan rules |
| Executable business rules | Say exactly when to use what, with exceptions | Reduces unstable model discretion |
| Skills progressive disclosure | Small catalog resident; full Skill body loaded on demand | Token and attention efficiency |
| Skill description as routing condition | Write when to use, when not to use, and counterexamples | Reduces missed or wrong Skill selection |
| Status bar at the end | Put current state in a trailing user/status message, maintained by code | Gives recency and attention; avoids editing the system prefix |
| Compression and isolation | Compress tool results between calls; isolate large work in subagents | Keeps the context useful without losing decisions |
| Tool description quality | Include boundaries, examples, performance hints and collaboration rules | Tool descriptions are operation manuals |
| Fixed few-shot examples | Use a stable example set; do not dynamically retrieve examples every turn | Dynamic examples rewrite the prefix and kill caching |

Caution: the note records that some original-book experiment percentages (e.g. reordering causing a >30% drop, detailed error messages improving 60%→95%) were not reproduced by the current experiments. Treat those as historical point estimates, not measured facts.

## 5. Current prompt gaps

| Gap | Current state | Consequence |
|---|---|---|
| Mixed language | English system prompt, Chinese tool descriptions | Inconsistent prefix; harder tool-schema reading; cache/key ambiguity |
| Dynamic data in system | `dynamicSuffix` includes runtime/Python/tool config; traces show `time_context` as a system section | Potential prefix churn; opposite of book §2.1 |
| Knowledge rules always on | `knowledgeEnabled` adds three long MCU paragraphs to the system prompt | Token cost; knowledge guidance duplicates Skills and creates a prompt variant |
| No explicit SOP | Rules are parallel paragraphs; no visible task loop | Model may skip evidence, plan, or verification |
| Thin tool descriptions | One-line Chinese descriptions for many tools | Tools lack boundaries, examples and failure guidance |
| No fixed few-shot | No stable examples for high-frequency failure modes | Inconsistent behavior on “ask before guessing”, “read before edit”, “knowledge first” |
| Skill descriptions are feature lists | Mostly “what it does” plus auto-trigger keywords | Missed or wrong Skill selection; e.g. legacy EIDE loaded but Make/GCC used |
| Output style is incomplete | “Communicate in user's language” only | No file/line reference format, no no-colon-before-tool-call guidance, no concision pattern |

## 6. Design conclusions

1. The system prompt should be a **small, stable policy document**, not a knowledge base.
2. Knowledge and MCU-specific procedures belong in `mcu-*` and project `kb-*` Skills; the system prompt only needs the routing sentence.
3. The prompt should have a **short task SOP** and explicit stop/ask conditions; detailed rules should be grouped under that SOP.
4. Tool descriptions should carry tool-specific boundaries and examples; the system prompt should not duplicate them.
5. Dynamic state (time, permission changes, active goal, environment) should be appended at the context tail, not rewritten into the static prefix.
6. Language should be consistent inside the technical layer; user-facing output follows the user's language.
