# gltf-budget-action

GitHub Action that runs [`gltf-budget`](https://www.npmjs.com/package/gltf-budget) on `.glb` / `.gltf` 3D assets in pull requests and writes a Markdown budget table to the GitHub Job Summary and optional sticky PR comment.

## Usage

```yaml
name: 3D Asset Budget Check

on:
  pull_request:

permissions:
  contents: read
  pull-requests: write

jobs:
  gltf-budget:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "20"
      - uses: rasmis1235/gltf-budget-action@v0.1.0
        with:
          paths: public/models
          preset: web-mobile
          fail-on-error: "true"
          comment-pr: "true"
```

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `paths` | `.` | Space-separated files or directories to scan |
| `preset` | `web-mobile` | `web-mobile`, `web-desktop`, `mobile-game`, `vr-standalone`, `pc-console`, or `roblox` |
| `config` | `""` | Optional path to `gltf-budget.config.json` |
| `fail-on-error` | `true` | Fail the step when any asset exceeds budget |
| `comment-pr` | `true` | Create/update a sticky PR comment on pull requests |
| `github-token` | `${{ github.token }}` | Token for commenting on pull requests |
| `gltf-budget-version` | `0.1.1` | Version of `gltf-budget` invoked via `npx` |

## Outputs

- `passed`: `"true"` or `"false"`
- `checked-count`: Number of checked assets
- `failed-count`: Number of failing assets
