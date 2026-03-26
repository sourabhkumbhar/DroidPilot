# DroidPilot

**MCP server that lets AI agents see, tap, and navigate Android devices.**

```
You: "Test the login flow on my app"
AI:   → screenshots device → explores UI → taps Sign In
      → types credentials → verifies screen changed → reports results
```

## How it works

DroidPilot gives AI agents full control of Android devices through the [Model Context Protocol (MCP)](https://modelcontextprotocol.io). The AI can see the screen, understand the UI hierarchy, tap elements by name, type text, scroll, navigate — and verify that every action actually worked.

```
screenshot / get_ui_tree          ← AI sees the screen
        │
        ▼
   AI reasons about what to do
        │
        ▼
   tap_element / type_text / scroll  ← AI acts
        │
        ▼
   auto-verification (state diff)    ← AI sees what changed
        │
        ▼
   next action...
```

## Quick Start

### 1. Install

```bash
npx @droidpilot/core
```

### 2. Add to your AI tool

<details>
<summary><b>Claude Code</b></summary>

Add to `~/.claude/mcp.json`:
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
</details>

<details>
<summary><b>Cursor</b></summary>

Add to `.cursor/mcp.json` in your project root:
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
</details>

<details>
<summary><b>Windsurf</b></summary>

Add to `~/.codeium/windsurf/mcp_config.json`:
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
</details>

<details>
<summary><b>VS Code (GitHub Copilot)</b></summary>

Add to `.vscode/mcp.json` in your project root:
```json
{
  "servers": {
    "droidpilot": {
      "command": "npx",
      "args": ["-y", "@droidpilot/core"]
    }
  }
}
```
</details>

<details>
<summary><b>Any MCP-compatible client</b></summary>

The server runs as a standard MCP stdio server. Add the following to your client's MCP configuration:
- **Command:** `npx`
- **Args:** `["-y", "@droidpilot/core"]`

Refer to your client's documentation for the exact config format.
</details>

### 3. Connect a device

USB debugging enabled, or start an emulator. Then just talk to your AI:

- **"Test this app"** — full systematic testing
- **"Explore and learn this app"** — map every screen and flow
- **"Tap the Sign In button"** — interact with specific elements
- **"Quick check the device"** — 30-second smoke test
- **"Run the login flow"** — test a specific user journey
- **"Run accessibility audit"** — check for a11y issues

## What's included

### 30 Tools

| Category | Tools |
|----------|-------|
| **Vision** | `screenshot`, `get_ui_tree`, `find_element` |
| **Interaction** | `tap`, `tap_element`, `long_press`, `swipe`, `scroll`, `type_text`, `press_key` |
| **App Knowledge** | `explore_app`, `learn_screen`, `teach_element`, `teach_flow`, `get_app_map`, `get_screen_knowledge`, `list_known_apps`, `add_app_note` |
| **Wait/Sync** | `wait_for` (element visible, element gone, activity change, UI idle) |
| **Diagnostics** | `diagnose`, `device_info` |
| **App Management** | `launch_app`, `stop_app`, `current_app`, `list_apps`, `install_apk` |
| **Device** | `list_devices`, `select_device`, `screen_size`, `adb_shell` |

### 5 AI Playbooks

Built-in prompts that teach the AI exactly how to test:

| Playbook | What it does |
|----------|-------------|
| `test_app` | Full 6-phase testing: understand → plan → test screens → test flows → edge cases → report |
| `explore_and_learn` | Systematically map every screen, element, and navigation path |
| `quick_check` | 30-second smoke test — is the device up? Is the app responsive? |
| `test_flow` | Run a specific user journey (saved or ad-hoc) |
| `accessibility_audit` | Check for missing labels, small tap targets, screen reader issues |

### Key Features

**Action Verification** — every tap/swipe/type automatically captures before/after state and reports what changed:
```
Tapped "Sign In" at (540, 1200)

--- What happened ---
Screen changed: LoginActivity → HomeActivity
New elements: Welcome back, Dashboard, Profile
Removed: Sign In, Create Account
```

**App Knowledge Engine** — AI learns your app's structure and remembers it across sessions. Knows every screen, what each button does, how to navigate between screens.

**Smart Element Finding** — find elements by text + ID + class + spatial proximity, with auto-scroll for off-screen elements.

**Diagnostics** — detects locked screens, permission dialogs, crash dialogs, ANR alerts, and suggests recovery actions.

## Project Structure

```
droidpilot/
├── packages/
│   └── core/              ← Open source MCP server (MIT)
│       └── src/
│           ├── index.ts          # 30 MCP tools + 5 prompts
│           ├── adb.ts            # ADB command layer
│           ├── state.ts          # Action verification engine
│           ├── element-finder.ts # Smart element resolution
│           ├── diagnostics.ts    # Device diagnostics
│           ├── app-map.ts        # App knowledge engine
│           └── prompts.ts        # AI testing playbooks
│
├── package.json           # Root
└── README.md
```

## License

MIT — free forever. Use it, modify it, sell it, whatever you want.

## Prerequisites

- **Node.js** >= 18
- **ADB** installed and in PATH
  - macOS: `brew install android-platform-tools`
  - Linux: `sudo apt install android-tools-adb`
  - Windows: [Download platform-tools](https://developer.android.com/tools/releases/platform-tools)
- Android device with USB debugging enabled, or an emulator

## Works With

- [Claude Code](https://claude.ai/claude-code) — Anthropic
- [Cursor](https://cursor.com) — AI code editor
- [Windsurf](https://codeium.com/windsurf) — Codeium
- [VS Code](https://code.visualstudio.com) — GitHub Copilot
- [ChatGPT](https://openai.com/chatgpt) — via MCP plugin
- Any [MCP](https://modelcontextprotocol.io)-compatible AI client

## Contributing

Contributions welcome! Please open an issue first to discuss what you'd like to change.

```bash
git clone https://github.com/sourabhkumbhar/droidpilot.git
cd droidpilot
npm install
npm run build
npm run dev   # runs the MCP server locally
```

## Roadmap

- [ ] Cloud device farm (remote devices over network)
- [ ] Parallel multi-device testing
- [ ] CI/CD integration (GitHub Actions)
- [ ] Web dashboard with live device streaming
- [ ] Test report generation (HTML, JUnit XML)
- [ ] Video recording of test runs
- [ ] Shared team app maps
- [ ] npm publish for `npx @droidpilot/core`
