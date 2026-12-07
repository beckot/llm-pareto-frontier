# LLM Pareto frontier

The public tracker compares capability with OpenRouter list prices and measured short-response throughput. GitHub Pages serves the `docs/` directory.

Run `node refresh.mjs` with Node.js 22+ to update the current data and weekly history. Use `--dry-run` to validate the feeds without writing. The Monday job lives outside this repository. No API credentials are required by the refresh.

- Quality: General Epoch Capabilities Index from [Epoch AI and the ECI authors](https://epoch.ai/eci), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- Cost: [Models.dev](https://github.com/anomalyco/models.dev) OpenRouter rates, MIT. Estimated USD for 1,000 input and 1,000 output tokens at standard list rates. Provider invoices and actual routed prices can differ.
- Speed: [Jwrede/llm-bench-data](https://github.com/Jwrede/llm-bench-data), [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Median from the seven complete UTC days before retrieval, based on at least 10 healthy, positive-throughput probes per model. The probe caps output at 20 tokens and can include routing overhead.

Model IDs are matched by exact normalized model name for quality, and exact OpenRouter slug for speed. Ambiguous names and missing measurements are excluded from the relevant chart. A snapshot belongs to its Helsinki Monday week. A repeat run in the same week updates that week's snapshot and compares it with the most recent earlier week. Cost and speed frontiers are computed independently.
