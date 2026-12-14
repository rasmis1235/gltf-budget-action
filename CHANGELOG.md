# Changelog

## 0.1.0 - 2026-12-14

- Initial release of `gltf-budget-action`.
- Composite GitHub Action running `gltf-budget` with presets or `gltf-budget.config.json`.
- Writes Markdown budget summary tables to `GITHUB_STEP_SUMMARY` and updates sticky PR comments via built-in `fetch`.
- Outputs `passed`, `checked-count`, and `failed-count` to `GITHUB_OUTPUT`.
