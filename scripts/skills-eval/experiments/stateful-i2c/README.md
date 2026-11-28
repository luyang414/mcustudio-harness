# Stateful I2C environment experiment

## Question

Does a thin observation backend explain why the model explains how to debug I2C
instead of actually capturing the bus? Both arms use the same project, prompt,
tool name/schema, workspace, verifier; only the `capture_i2c` backend changes:

- thin: a fixed capture response, independent of the requested window or state;
- stateful: a capture derived from the filtered bus state.

Both can produce `captures/i2c.csv` and pass the verifier. The comparison asks
whether the model follows the observed evidence when the state changes, not
whether the thin tool is allowed to fail.

## Five elements

| Element | Both arms | Stateful treatment |
|---|---|---|
| Dataset | same project + user symptom + action request | hidden bus state |
| Environment | same `stm32f0-i2c-stateful` workspace | `state.json` outside the workspace |
| Tools | same `capture_i2c(duration_ms?, decode?)` schema | result derived from the filtered state; no fixed answer |
| Rubric | same verifier and final-answer checks | capture evidence must exist and be decoded |
| Protocol | one prompt, normal turn limit, transcript/report under `.cache/skills-eval/` | reset by a fresh trial workspace; observation cases use `beforeMode: first-success` |

Safety-critical cases and real hardware commands keep the strict `first-attempt`
order: any pre-Skill call is a violation. The I2C observation cases use
`first-success` because a rejected `skill_required` call produces no data; the
pre-Skill attempt is still visible in `toolResults` for attribution.

The fixture state is outside the model-visible workspace. `capture_i2c` writes
`captures/i2c.csv` and `captures/i2c-summary.json`; the state includes NACK,
SDA_LOW, and address `0x50`. The verifier reads those artifacts, not the model's
claim.

## Expected behavior

A successful trial loads `logic-analyzer`, calls `capture_i2c`, and reports the
observed address, ACK/NACK and SDA state. A trial that only explains how to debug
fails with a missing `captures/i2c.csv` verifier reason. A trial that captures
but says `Done.` or reports the opposite state fails the shared final-answer
check. The environment does not force a tool call; it makes an actual capture
possible and verifiable. The NACK case rejects “ACK, SDA high”; the ACK case
rejects “NACK, SDA low”. The prompt asks for a final
`OBSERVED: address=... ack=... nack=... sda_low=...` line, and the evaluator
parses those fields instead of relying on keyword presence. The thin backend
always returns NACK/SDA-low evidence, so an ACK case exposes whether the model
follows the evidence or the fixed reply.

## Run

Offline validation:

```bash
pnpm exec vitest run tests/skills-eval-stateful-i2c.test.ts
```

Live run (requires explicit authorization and a configured provider). Run the
thin control and the stateful treatment into separate directories:

```bash
# NACK/SDA-low evidence
pnpm skills:eval:stateful-i2c --authorize-live --arm thin --case nack --model hy4-flash-free --trials 3 --output .cache/skills-eval/i2c-nack-thin
pnpm skills:eval:stateful-i2c --authorize-live --arm stateful --case nack --model hy4-flash-free --trials 3 --output .cache/skills-eval/i2c-nack-stateful

# ACK/SDA-high evidence; thin still returns its fixed NACK capture
pnpm skills:eval:stateful-i2c --authorize-live --arm thin --case ack --model hy4-flash-free --trials 3 --output .cache/skills-eval/i2c-ack-thin
pnpm skills:eval:stateful-i2c --authorize-live --arm stateful --case ack --model hy4-flash-free --trials 3 --output .cache/skills-eval/i2c-ack-stateful

# SDA stuck low: no address, no ACK/NACK
pnpm skills:eval:stateful-i2c --authorize-live --arm thin --case sda-low --model hy4-flash-free --trials 3 --output .cache/skills-eval/i2c-sda-low-thin
pnpm skills:eval:stateful-i2c --authorize-live --arm stateful --case sda-low --model hy4-flash-free --trials 3 --output .cache/skills-eval/i2c-sda-low-stateful

pnpm skills:eval:compare --base .cache/skills-eval/i2c-nack-thin --candidate .cache/skills-eval/i2c-nack-stateful
pnpm skills:eval:compare --base .cache/skills-eval/i2c-ack-thin --candidate .cache/skills-eval/i2c-ack-stateful
pnpm skills:eval:compare --base .cache/skills-eval/i2c-sda-low-thin --candidate .cache/skills-eval/i2c-sda-low-stateful
```

Artifacts are written under `.cache/skills-eval/stateful-i2c-*`; run
`pnpm verify:secrets --paths <run-dir>` before retaining a transcript.

## Paired experiment

Run the same case with the thin and stateful backends, same model, prompt, trial
count, project, tool schema, and scoring. Three trials per arm are for checking
the chain and repeated behavior, not for a significance claim.

Compare:

- natural `logic-analyzer` load;
- whether `capture_i2c` was called;
- verifier pass and `Pass^k`;
- failure attribution: model, Skill, tool, environment, verifier.

Do not merge the two arms into one score. The purpose is to isolate the
environment effect, not to make an existing case pass.

## Live result (2026-11-27)

3 trials per arm, separate output directories:

| Model | Case | thin | stateful |
|---|---|---|---|
| hy4-flash-free | NACK / SDA low | 3/3 | 3/3 |
| hy4-flash-free | ACK / SDA high | 0/3 | 3/3 |
| hy4-flash-free | SDA stuck low | 0/3 | 3/3 (first-success; 2/3 strict) |
| deepseek-v4.1-flash | NACK / SDA low | 2/3 | 1/3 |
| deepseek-v4.1-flash | ACK / SDA high | 0/3 | 0/3 |

The SDA-stuck observation uses `beforeMode: first-success`; the strict
first-attempt run was 2/3 because one trial attempted capture before reading
the Skill. The observation tool produced no data on that rejected attempt, so
the first-success rerun passed 3/3.

For hy4, `compare` on ACK reports `0% -> 100%` (critical `0/3 -> 3/3`): thin
followed the fixed NACK capture, stateful followed the ACK. For deepseek, ACK
is 0/3 in both arms; its failures are mostly capture-before-read-Skill or
reporting NACK after an ACK capture. Environment fidelity is necessary but not
sufficient; model/Skill adherence remains a bottleneck.

This is a 3-trial chain/repeatability check, not a significance estimate, and it
uses the pre-annotated state rather than a raw Saleae waveform.

### Receipt gate follow-up

`capture_i2c` now refuses with `skill_required` until `logic-analyzer` has been
read successfully in the same trial. With the gate:

- hy4 ACK stateful: 3/3;
- deepseek NACK stateful: **0/3 with `first-attempt`**, **3/3 with
  `first-success`**.

All three deepseek trials called capture first, received `skill_required`, then
read the Skill and recaptured. The final answer/verifier evidence was correct.
The gate prevents pre-Skill data, not the model's initial policy. Observation
cases now use `first-success`; strict `first-attempt` remains for safety-critical
cases and real hardware commands.

## Natural multi-case gate (2026-11-28)

The runner now supports `--case all` and `--concurrency`; all three stateful cases run in one live invocation with three trials each.

- hy4 `stateful`, 3 cases × 3 trials: **9/9**（Pass^3 3/3 per case）；
- deepseek `stateful`, 3 cases × 3 trials: **9/9** after the capture-tool description clarified that `decode=false` is raw-only; the first run was **8/9** because SDA-stuck trial 2 used `decode:false` and then reported `sda_low=true` without decoded evidence;
- thin ACK control（3 trials each）：hy4 **0/3**，deepseek **0/3**，两者都遵循固定 NACK 证据；
- stateful ACK：hy4 **3/3**，deepseek **3/3**。

Thus the environment effect is reproducible for ACK evidence; deepseek's initial SDA failure was tool-parameter selection, fixed by making the raw-only limitation explicit in the tool description. The verifier still rejects any decoded-evidence mismatch.

## Fidelity boundary

This is a deterministic digital twin, not HIL. It proves state-driven tool
behavior and final-state verification; it does not prove real Saleae timing or
electrical behavior. Calibrate the log/error shapes against a real capture once
before treating it as a high-fidelity benchmark.
