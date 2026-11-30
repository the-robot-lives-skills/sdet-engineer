# Fuzz Testing

Deep reference on coverage-guided, structure-aware, and grammar-based fuzzing: how each finds
bugs, how to write a harness that doesn't waste the fuzzer's time, how to manage a corpus, why
sanitizers are the actual oracle, and how to triage what falls out. Read this when the seam is
untrusted input — a parser, decoder, deserializer, codec, or protocol implementation — and
example-based tests have stopped finding anything.

## Fuzzing Taxonomy

| Kind | Input source | Feedback | Finds | Cost |
|------|-------------|----------|-------|------|
| **Dumb / random** | Uniform random bytes | None | Crashes in code reachable from garbage input — shallow | Trivial to set up, weak yield |
| **Mutation-based** | Random bit-flips/splices on seed corpus | None or coverage | Whatever mutating valid-ish inputs reaches | Low setup, better yield than dumb |
| **Generation-based (grammar)** | Inputs synthesized from a grammar/spec | None or coverage | Deep, structurally valid inputs a mutator can't reach by flipping bits | Grammar authoring cost, high yield on structured formats |
| **Coverage-guided (greybox)** | Mutation + instrumentation feedback | Edge/branch coverage of the target binary | New code paths automatically, without a spec | Needs instrumented build; highest yield-per-CPU-hour of the practical options |
| **Whitebox / concolic** | Symbolic execution + constraint solving on the binary | Path constraints, SMT-solved | Paths gated by a magic-number check or checksum a mutator will never flip into | Solver cost blows up with path count; SAGE/KLEE/angr-class tooling, research-grade in most orgs |

Default to coverage-guided for anything that takes bytes. Reach for generation/grammar when the
format's validity gate is too narrow for a mutator to survive (a parser that rejects 99.99% of
mutated inputs before line 2). Whitebox is a specialist tool for one function you can't crack any
other way, not a general strategy.

## Coverage-Guided Fuzzing Mechanics

The loop, concretely (libFuzzer/AFL++ shape):

1. **Instrumentation.** The target is compiled with edge-coverage instrumentation (SanitizerCoverage
   `-fsanitize=fuzzer` under Clang, or AFL's `afl-cc`). Each control-flow edge gets a counter.
2. **Corpus as a coverage-maximizing set**, not a test suite. Every input in the corpus exists
   because it was the *first* input observed to hit some new edge (or edge-hit-count bucket).
   Redundant inputs — same coverage, different bytes — are pruned (`-merge=1` / `afl-cmin`).
3. **Mutation strategies** applied to a corpus entry to produce the next candidate: bit flips,
   byte flips, arithmetic increment/decrement on integers, block insertion/deletion/duplication,
   splicing two corpus entries together, and dictionary-token substitution (below).
4. **The feedback loop**: run candidate → did it hit a new edge or a new hit-count bucket? Yes →
   add to corpus, it becomes a future mutation parent. No → discard (or keep briefly for energy
   scheduling) and try the next mutation. Crash → save the reproducer, keep fuzzing.

Why this beats random input by orders of magnitude: random fuzzing re-derives the same shallow
50 lines forever because the odds of randomly satisfying a `magic == 0xCAFEBABE` check are
astronomically low. Coverage guidance turns "found a new edge" into a search gradient — the
fuzzer *keeps* whatever byte sequence it took to get past that check and mutates from there, so
it climbs into the parser incrementally instead of re-rolling the dice on the whole input every
time.

## Writing a Good Fuzz Target

**The harness contract.** A fuzz target is a function, not a program:

```c
// libFuzzer entry point — one call per input, called millions of times per run
extern "C" int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size) {
  if (size < 4) return 0;                 // reject too-short input cheaply, don't crash on it
  MyParser parser;
  parser.parse(data, size);               // exercise exactly one entry point
  return 0;                               // non-zero return values are reserved, always return 0
}
```

Requirements, all load-bearing:

- **Takes a byte slice.** No file paths, no stdin, no argv — libFuzzer/AFL feed bytes directly
  or via a temp file it manages; your function signature takes `(data, size)`.
- **Exercises one entry point.** Not "parse, then render, then serialize, then diff" — that
  conflates three SUTs' bugs into one crash and makes minimization and triage far harder.
- **No I/O.** No network, no reading real files, no logging to disk on the hot path — I/O is the
  single biggest throughput killer and coverage-guided fuzzing lives or dies on execs/second.
- **No randomness.** No `rand()`, no current-time seeding, nothing not derived from `data`. A
  target that behaves differently on the same input on two runs makes crashes unreproducible and
  poisons the coverage feedback (same input, different coverage, corpus thrashes).
- **Fast.** Sub-millisecond per exec is the target for a coverage-guided run; a target that takes
  100ms starves the fuzzer of the millions of execs a real bug hunt needs. Profile before fuzzing.
- **Deterministic.** Same bytes in, same behavior out, every time — required for reproducibility,
  minimization, and dedup to work at all.
- **Crashes on the bug.** An out-of-bounds read that doesn't crash (mercy of allocator layout)
  is invisible without a sanitizer — see Sanitizers below. Free-standing `assert()`s on invariants
  the fuzzer should never violate turn silent logic bugs into crashes too.

**Common harness mistakes:**

| Mistake | Symptom | Fix |
|---------|---------|-----|
| Target does setup (file open, DB connect, TLS handshake) per call | Execs/sec in the tens, not thousands | Hoist setup out of `LLVMFuzzerTestOneInput`, or add `LLVMFuzzerInitialize` for one-time init |
| Target reads `data` non-deterministically (e.g., treats it as a seed to a PRNG, or races on shared state) | Same crashing input doesn't reproduce; corpus never stabilizes | Make every byte of behavior a pure function of `data`; ban global mutable state across calls |
| Interesting code is behind a checksum/magic-number/length-prefix the mutator can't guess | Fuzzer plateaus at low coverage the first minute and never moves | Strip the check for fuzzing (behind `#ifdef FUZZING_BUILD`), seed a dictionary with the magic bytes, or fuzz post-validation state (below) |
| Target frees/reuses `data` pointer past return | Rare, seemingly-random ASan false-positive-looking failures | libFuzzer owns `data`'s lifetime for the call only — never retain the pointer |
| Harness silently catches and swallows all exceptions/signals | Fuzzer runs "clean" for weeks on genuinely buggy code | Only catch the exceptions that represent expected rejection of malformed input; let everything else propagate |

## Structure-Aware Fuzzing

When raw bytes can't get past a parser's own validation (checksums, length fields, a
magic header, a two-pass grammar), coverage guidance alone plateaus. Three approaches, in
increasing setup cost:

**1. Fuzz the post-parse structure directly.** Skip the outer envelope; feed the fuzzer straight
into the function that operates on the already-parsed struct. This finds bugs in the logic layer
but not in the parser itself — pair it with a *separate* target that fuzzes the raw parser so the
parser doesn't go unfuzzed.

```c
// Fuzzing logic that operates on a struct, not the wire format
extern "C" int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size) {
  FDP fdp(data, size);                    // FuzzedDataProvider: a byte-consuming cursor
  Config cfg;
  cfg.retries   = fdp.ConsumeIntegralInRange<int>(0, 10);
  cfg.timeout_ms = fdp.ConsumeIntegral<uint32_t>();
  cfg.mode      = fdp.ConsumeEnum<Mode>();
  run_pipeline(cfg);                      // exercises the logic the parser normally feeds
  return 0;
}
```

**2. Arbitrary/derive-style typed input generation.** Rust's `arbitrary` crate (and libFuzzer's
`FuzzedDataProvider` in C++, shown above) turn a byte stream into a typed value via a
deterministic, derivable mapping — `#[derive(Arbitrary)]` on a struct gives you a fuzz target
that takes the struct, not bytes, while the fuzzer still only ever sees and mutates bytes
underneath:

```rust
#[derive(arbitrary::Arbitrary, Debug)]
struct Packet { kind: u8, len: u16, payload: Vec<u8> }

fuzz_target!(|pkt: Packet| {
    let _ = handle_packet(&pkt);   // logic under test, no manual byte-cursor code
});
```

**3. Protobuf / libprotobuf-mutator style structured mutators.** For formats naturally shaped
like a schema (many real-world binary and RPC formats are), define a `.proto` message shaped
like the valid structure space and let `libprotobuf-mutator` do structurally-valid mutation
(mutating an int field stays an int field; it never produces a token-invalid tree). This is how
most OSS-Fuzz targets for compilers, RPC servers, and complex binary formats reach deep code —
grammar-shaped mutation instead of byte-shaped mutation.

All three trade "the fuzzer might discover the format on its own" for "you encoded the format's
shape so the fuzzer's mutations stay valid" — worth it exactly when raw-byte fuzzing has
plateaued below the coverage you need.

> For invariant-style oracles once the input is structured, see [property-based-testing.md](property-based-testing.md).

## Grammar-Based Fuzzing

For languages, query languages (SQL, GraphQL), config formats, and other CFG-shaped inputs, a
grammar-based generator (radamsa-style, or a hand-rolled recursive generator, or a
context-free-grammar fuzzer like `dharma`) constructs inputs that are syntactically valid by
construction, then optionally still gets mutated (grammar-then-mutate, as libprotobuf-mutator
does).

**When a grammar beats coverage-guidance:** the validity gate is syntactic and narrow (a
compiler front-end, a SQL parser) — coverage-guided byte fuzzing spends nearly all its budget
producing syntax errors that die in the lexer.

**When it's the wrong investment:** the format is simple (fixed-width binary, TLV) — a grammar
adds authoring and maintenance cost for a search space a coverage-guided byte fuzzer already
covers in minutes. Also wrong when the grammar itself would need to encode semantic constraints
(the grammar can produce "column exists" SQL but not "column referenced actually exists in this
schema") — you'll spend more effort maintaining the grammar than you'd spend triaging the
false-negative gap it doesn't cover.

## Corpus and Dictionary Management

**Seeding.** Start the corpus from real inputs: sample production payloads, files from the
existing test suite, files from format-specific sample repositories (e.g., the format's own
conformance test suite). A coverage-guided fuzzer given zero seeds ("cold start") can eventually
bootstrap valid-looking input from nothing, but seeding cuts time-to-first-interesting-coverage
from hours to seconds for anything non-trivial.

**Minimization (`cmin`).** Periodically reduce the corpus to the smallest set of inputs that
preserves total coverage (`afl-cmin`, libFuzzer's `-merge=1`). An unminimized corpus accumulates
near-duplicate entries that slow every subsequent run without adding search power — run cmin
after every seeding pass and periodically during long campaigns.

**Dictionaries** are lists of magic tokens (`"\x89PNG"`, `"SELECT"`, `"Content-Length:"`) the
fuzzer will insert verbatim during mutation instead of trying to construct them one bit-flip at a
time. A dictionary entry is the cheapest possible fix for "the fuzzer can't guess this literal" —
always add one before reaching for grammar-based fuzzing.

```
# libFuzzer/AFL dictionary format
kw1="SELECT"
kw2="INSERT"
magic="\x89PNG\x0d\x0a\x1a\x0a"
```

**Corpus in version control vs external storage.** Check in a small curated *regression* corpus
(one minimized reproducer per historically-found bug) — this is what runs in CI on every diff
(see Continuous Fuzzing). Do not check in the full, ever-growing exploration corpus from a
long-running campaign; it can reach gigabytes and most of it is redundant with cmin applied
anyway. Store the exploration corpus in artifact storage keyed to the fuzz target, restored at
the start of each continuous run and re-uploaded (post-cmin) at the end.

**Corpus rot.** A corpus tuned against version N of the target silently loses relevance as the
target's parsing logic changes shape underneath it — coverage plateaus not because the bug
surface is exhausted but because the corpus no longer represents interesting inputs for the
current code. Symptom: coverage percentage stuck for weeks despite continuous fuzzing. Fix:
periodically re-seed from fresh production/real-world samples, not just from the fuzzer's own
history.

## Sanitizers as the Oracle

**This is the load-bearing fact of fuzzing in unsafe languages: fuzzing without a sanitizer
mostly finds crashes; fuzzing with one finds memory-safety and undefined-behavior violations
that would otherwise corrupt state silently and pass every test you have.** An off-by-one heap
read that returns garbage but doesn't segfault is invisible to a fuzzer with no sanitizer built
in — the process exits 0, the fuzzer moves on, and the bug ships. The sanitizer is what turns
"technically undefined behavior" into "immediate, minimizable crash."

| Sanitizer | Bug class caught | Runtime cost | Notes |
|-----------|------------------|---------------|-------|
| **ASan** (AddressSanitizer) | Heap/stack/global buffer overflow, use-after-free, use-after-return, double-free | ~2x slowdown, ~2-3x memory | Default pairing for `-fsanitize=fuzzer,address`; run this on essentially everything |
| **UBSan** (UndefinedBehaviorSanitizer) | Signed integer overflow, misaligned pointer access, null-pointer-plus-offset, invalid enum values, invalid shifts | Low (~10-20%) | Cheap enough to combine with ASan in the same build (`-fsanitize=fuzzer,address,undefined`) |
| **MSan** (MemorySanitizer) | Use of uninitialized memory | ~2-3x slowdown | Requires *all* linked code (including libc++) built with MSan instrumentation — usually its own dedicated build, not combinable with ASan |
| **TSan** (ThreadSanitizer) | Data races, lock-order inversions | ~5-15x slowdown, high memory | Only useful for targets that are actually concurrent; fuzzing single-threaded code under TSan wastes the run |

Default recipe: `clang -fsanitize=fuzzer,address,undefined` for the primary campaign; a separate
MSan build and a separate TSan build (if the target is concurrent) as parallel, lower-frequency
jobs — don't try to combine all four in one binary.

## Oracles Beyond Crashes

Crashing is one failure signal, and in memory-safe languages (Elixir, Python, JS/TS) it is
*rarely the interesting one* — a language runtime that raises a caught exception on bad input is
not a fuzzing finding by itself. **This does not mean fuzzing doesn't apply to memory-safe
stacks — it means the oracle has to be something other than "the process crashed."** Four
oracles that work regardless of language:

- **Assertions inside the SUT.** `assert`/`refute` on invariants the code claims to maintain
  internally (a balance that must never go negative, a parser that must never produce a node with
  a dangling parent pointer). This is the direct analog of a sanitizer for logic bugs.
- **Differential fuzzing.** Run the same input through two implementations that are supposed to
  agree — old parser vs new parser, your codec vs the reference codec, a hand-rolled JSON parser
  vs the stdlib one — and fail when outputs diverge. This is the single highest-yield oracle for
  rewrites and format-compatibility work, and needs no crash at all.
- **Round-trip properties.** `decode(encode(x)) == x`, or `parse(serialize(ast)) == ast`. Failure
  doesn't require a crash, just an inequality — directly usable in Elixir/Python/JS.
- **Resource-exhaustion detection.** Cap wall-clock time and memory per input and treat a timeout
  or OOM as a finding (algorithmic-complexity/DoS bugs — a regex or parser with exponential
  blowup on crafted input). This is often the *majority* of what fuzzing finds in interpreted
  languages, where a memory-safety bug is structurally impossible but a quadratic-blowup parser
  is not.

> For PBT-shaped invariants and generators reusable as fuzzing oracles, see [property-based-testing.md](property-based-testing.md).

## Crash Triage

1. **Deduplicate by stack hash.** Group crashes by a hash of the top N frames (libFuzzer/AFL do
   this by default via `-artifact_prefix` naming and dedup tokens). Two crashing inputs with the
   same top-frame stack are (almost always) the same bug — don't triage every one individually.
2. **Minimize the reproducer.** `libFuzzer -minimize_crash=1` or `afl-tmin` repeatedly re-runs the
   crash on shrunk variants of the input to find the smallest byte sequence that still crashes —
   essential before filing, since a 40KB crashing blob is unreadable and a 6-byte one is a code
   review.
3. **Distinguish root causes from stacks.** Stack-hash dedup is a heuristic, not ground truth: one
   root cause (a corrupted length field) can crash in N different unrelated-looking places
   downstream, and conversely, two different bugs can crash in the same helper function. Confirm
   root cause by reading the minimized input against the code path, not by stack shape alone.
4. **Convert each unique crash into a checked-in regression test.** The minimized reproducer
   becomes a permanent corpus entry under the regression corpus (see Continuous Fuzzing) *and*
   an explicit unit test asserting the fix — the corpus entry alone can silently stop mattering if
   someone deletes or reworks the fuzz target later.

## Continuous Fuzzing

| Mode | Duration | Where it runs | Purpose |
|------|----------|----------------|---------|
| **Regression-corpus replay** | Seconds | Merge-gating CI, every PR | Re-run the checked-in minimized reproducers; catches reintroduced known bugs |
| **Short diff-fuzzing** | Minutes | CI, on PRs touching the target | New-code smoke pass; catches obvious regressions in changed parsing logic before merge |
| **Long-running dedicated fuzzing** | Hours to weeks, continuous | Dedicated infra, out of band from merges | The actual bug-finding; coverage climbs slowly and unevenly, not a signal a merge gate can wait on |

**OSS-Fuzz / ClusterFuzz model**: build once, fuzz continuously across a fleet, auto-file issues
on new unique crashes, auto-verify fixes by re-running the minimized reproducer, auto-close
issues once fixed. The organizing idea worth copying even without the tooling: fuzzing is a
*standing service*, not a step in a pipeline — findings arrive asynchronously and get triaged
like any other bug report, not blocked on or blocking a specific PR.

**The flake hazard — do not gate merges on a live long fuzz run.** A fuzz run's "pass/fail" is a
function of luck and CPU-seconds allotted, not of correctness — the same commit can fail a
5-minute fuzz slice today and pass tomorrow purely from where the random search happened to look.
Putting that on the merge gate produces exactly the kind of flake this skill's
[flaky-tests-and-determinism.md](flaky-tests-and-determinism.md) taxonomy exists to eliminate.
Correct split: gate merges on the **regression corpus** (deterministic, fast, real pass/fail);
run continuous fuzzing out of band and route its findings through the normal bug-triage path,
not through the PR's required-checks list.

## Per-Stack

**C/C++** — the reference environment; most fuzzing tooling assumes this stack.

- **libFuzzer**: in-process, coverage-guided, ships with Clang/LLVM. Fastest iteration loop
  (no fork per input) but a crash can corrupt the fuzzer process itself, so pair with periodic
  restarts on very long campaigns.
- **AFL++**: fork-server-based, coverage-guided, broader instrumentation options (works on
  binaries you can't easily recompile with `-fsanitize=fuzzer`, via QEMU or Frida modes).
  Preferred when the target is a full CLI binary rather than an in-process library call.
- **honggfuzz**: another fork-server coverage-guided fuzzer, notable for built-in hardware-counter
  feedback (branch coverage via perf counters) as an alternative to compile-time instrumentation.

```c
// A complete libFuzzer target for a length-prefixed record parser
#include <stdint.h>
#include <stddef.h>
#include "record_parser.h"

extern "C" int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size) {
  if (size < 2) return 0;
  Record rec;
  int rc = record_parse(data, size, &rec);
  if (rc == 0) {
    // round-trip oracle: a successfully parsed record must re-serialize
    // to bytes that reparse to an identical record
    uint8_t buf[4096];
    size_t out_len = record_serialize(&rec, buf, sizeof(buf));
    Record rec2;
    if (record_parse(buf, out_len, &rec2) != 0 || !record_eq(&rec, &rec2)) {
      __builtin_trap();   // fail loudly; this is a logic bug, not a crash bug
    }
  }
  return 0;
}
```

Build: `clang -g -O1 -fsanitize=fuzzer,address,undefined record_parser.c fuzz_target.c -o fuzz_target`.

**Python** — **atheris** (libFuzzer bound into CPython via a native extension) is the practical
coverage-guided option; it instruments Python bytecode for coverage feedback the same way
libFuzzer instruments native edges. Combine with a differential or round-trip oracle, since
Python has no ASan-equivalent for its own memory (though atheris *can* also fuzz C-extension
code paths for genuine memory-safety bugs in native deps).

```python
import atheris, sys

def TestOneInput(data):
    fdp = atheris.FuzzedDataProvider(data)
    raw = fdp.ConsumeUnicode(fdp.remaining_bytes())
    try:
        parsed = my_config_parser.parse(raw)
    except my_config_parser.ParseError:
        return  # expected rejection of malformed input, not a finding
    # round-trip oracle
    assert my_config_parser.parse(my_config_parser.dump(parsed)) == parsed

atheris.Setup(sys.argv, TestOneInput)
atheris.Fuzz()
```

**JS/TS** — no mainstream coverage-guided fuzzer with the maturity of libFuzzer/atheris.
`jsfuzz` (coverage-guided, libFuzzer-inspired, largely unmaintained) exists but treat it as a
fallback. The practical default is fuzz-*adjacent*: **fast-check**, a property-based generator
(random, not coverage-guided) whose `fc.assert(fc.property(...))` loop plays the same "throw
lots of generated input at an invariant" role without instrumentation. Good enough for
round-trip and differential oracles on parsers/serializers; weaker than true coverage-guided
fuzzing for finding deep, narrow-gated paths.

> Generator and shrinking mechanics for fast-check: see [property-based-testing.md](property-based-testing.md).

**Elixir/Erlang** — **no coverage-guided fuzzer exists for the BEAM** with the maturity of the
C/Python tooling; the practical substitute is property-based testing with **StreamData** (in
tree, `ExUnitProperties`) or **PropEr** (Erlang-native, richer stateful-property support). Treat
every "fuzz this decoder" requirement as "write a StreamData property with a generator shaped
like malformed-but-plausible input, plus a round-trip or non-crash oracle":

```elixir
property "decoder never raises on arbitrary binaries" do
  check all bin <- binary() do
    case MyProtocol.Decoder.decode(bin) do
      {:ok, _term} -> :ok
      {:error, _reason} -> :ok  # rejection is fine
      # anything else — including a raised exception StreamData reports —
      # is the finding
    end
  end
end
```

What you lose without coverage guidance: the search has no feedback signal, so it won't
climb past a checksum or a length-prefix validation the way a real fuzzer does. Compensate by
constructing the generator to bypass the gate deliberately (generate a valid header + arbitrary
payload, mirroring the structure-aware approach above) rather than hoping StreamData finds the
gate on its own.

## API-Level Fuzzing

Fuzzing isn't only for byte-level parsers — it applies at the API boundary, across all stacks:

- **RESTler** (Microsoft): stateful REST API fuzzer that infers a dependency graph from an
  OpenAPI/Swagger spec (this endpoint's output feeds that endpoint's input) and fuzzes sequences
  of calls, not single requests — finds bugs that only manifest across a multi-call workflow.
- **schemathesis**: property-based API testing against an OpenAPI/GraphQL schema — generates
  requests conforming to the schema (and deliberately schema-violating ones) and checks response
  conformance, plus can be pointed at Hypothesis-based custom checks for business invariants.

Both apply regardless of the service's implementation language, since they fuzz through the wire
protocol, not the source — the natural fuzzing entry point for services where the memory-unsafe
byte-level attack surface described above doesn't exist internally, but the parsing-untrusted-
input problem still does (deserializing the request body is still a decoder).

## Security Framing

Fuzzing untrusted-input parsers and decoders is the highest-yield security-testing technique
available per engineer-hour — most memory-safety CVEs in widely-used C/C++ software (image
codecs, compression libraries, font renderers, network protocol stacks) were found by fuzzing,
not by manual review. Any code that parses attacker-controlled bytes before authentication is a
priority fuzz target regardless of language.

> For the security-testing program this feeds into — abuse cases, SAST/DAST/SCA, pentest handoff — see [security-testing.md](security-testing.md).
> For threat surface identification that decides *which* parsers are worth fuzzing first, see **threat-modeler**.
> For triaging a fuzzer-found failure once it's a filed bug, see [test-debugging-and-triage.md](test-debugging-and-triage.md).
> For C/C++ build and sanitizer setup shared with the rest of the stack's test suite, see [stacks/c-cpp-unity.md](stacks/c-cpp-unity.md).
