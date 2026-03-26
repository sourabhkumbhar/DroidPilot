# @droidpilot/core

Open source MCP server that lets AI agents control Android devices via ADB.

This is the core engine of [DroidPilot](https://github.com/sourabhkumbhar/DroidPilot) — 30 tools for screen interaction, 5 AI testing playbooks, an app knowledge engine, and action verification.

See the [main README](../../README.md) for full documentation.

## Quick Start

```bash
npx @droidpilot/core
```

Or add to your AI tool's MCP config:

```json
{
  "mcpServers": {
    "droidpilot": {
      "command": "npx",
      "args": ["-y", "@droidpilot/core"]
    }
  }
}
```

## License

MIT — use it however you want.
