# codebase-dna Benchmarks

This harness benchmarks codebase-dna's own static signals before involving live LLMs.

Run:

```bash
npm run benchmark
```

Each case in `cases.json` defines a fixture, an agent-style task prompt, the expected risk, the expected codebase-dna signal, and pass/fail assertions. The current fixtures cover naming drift, explicit forbidden imports, contract signals, and call-impact resolution through imports, namespaces, typed parameters, local constructor aliases, and external calls.

The output reports pass/fail per scenario plus a summary count that can be cited in the README or release notes.
