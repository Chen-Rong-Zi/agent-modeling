# CLI examples

These files are synthetic and self-contained. They exist to demonstrate and test
the packaged CLI; they do not describe a production repository.

| File | Purpose |
| --- | --- |
| `business-model.json` | Minimal clean business model. It validates with exit 0 even without `--root`, and is used by the CLI tests and the `serve` demonstration. |
| `system.json` | Minimal clean viewer `AuthoredModel` with `flow` and `chains` metadata. It validates with exit 0. |
| `models/trip-cash-advance.json` | The former Pages default: the full EMS trip/cash-advance `AuthoredModel`. It is kept as a valid, traceable example. |
| `evidence/sample.txt` | Synthetic evidence lines referenced by `business-model.json`. |

The production model is intentionally not copied here. It is used only as an
external negative fixture during verification; its stale `E099` evidence pointer
must keep causing `validate` to exit 1.

Run both examples from the package root:

```sh
system-model-viewer validate examples/business-model.json
system-model-viewer validate examples/system.json
```

When `--root` is omitted, evidence paths are checked against the current working
directory first and then against the model file's directory. The bundled
business model therefore works without an extra `--root examples`.
