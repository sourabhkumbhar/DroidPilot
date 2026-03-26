#!/usr/bin/env node

import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as adb from "./adb.js";
import * as state from "./state.js";
import * as finder from "./element-finder.js";
import * as diag from "./diagnostics.js";
import * as appMap from "./app-map.js";
import { PROMPTS } from "./prompts.js";

const server = new McpServer({
  name: "droidpilot",
  version: "0.4.0",
});

// ─── Device selection ──────────────────────────────────────────────

let selectedDevice: string | null = null;

function device(): string | null {
  return selectedDevice;
}

/**
 * Helper: format a verified action response.
 * Every mutation tool uses this to return action result + state diff.
 */
function verifiedResponse(actionText: string, diff: state.StateDiff | null) {
  let text = actionText;
  if (diff) {
    text += `\n\n--- What happened ---\n${diff.summary}`;
  }
  return { content: [{ type: "text" as const, text }] };
}

// ═══════════════════════════════════════════════════════════════════
// DEVICE MANAGEMENT
// ═══════════════════════════════════════════════════════════════════

server.tool(
  "list_devices",
  "List all connected Android devices/emulators",
  {},
  async () => {
    const devices = await adb.listDevices();
    if (devices.length === 0) {
      return {
        content: [{
          type: "text",
          text: "No devices connected. Connect a device via USB or start an emulator.",
        }],
      };
    }
    if (!selectedDevice && devices.length > 0) {
      selectedDevice = devices[0]!.serial;
    }
    const list = devices
      .map((d) => `${d.serial === selectedDevice ? "→ " : "  "}${d.serial} (${d.state}) model=${d.model || "unknown"}`)
      .join("\n");
    return { content: [{ type: "text", text: `Connected devices:\n${list}` }] };
  }
);

server.tool(
  "select_device",
  "Select which device to control (by serial number)",
  { serial: z.string().describe("Device serial number from list_devices") },
  async ({ serial }) => {
    const devices = await adb.listDevices();
    const found = devices.find((d) => d.serial === serial);
    if (!found) {
      return {
        content: [{ type: "text", text: `Device ${serial} not found. Use list_devices to see available devices.` }],
        isError: true,
      };
    }
    selectedDevice = serial;
    return { content: [{ type: "text", text: `Selected device: ${serial}` }] };
  }
);

server.tool(
  "device_info",
  "Get detailed device information: model, Android version, screen size, battery, etc.",
  {},
  async () => {
    const info = await diag.getDeviceInfo(device());
    const text = [
      `Device: ${info.manufacturer} ${info.model} (${info.serial})`,
      `Android: ${info.androidVersion} (API ${info.apiLevel})`,
      `Screen: ${info.screenSize.width}x${info.screenSize.height} @ ${info.density}dpi`,
      `Battery: ${info.batteryLevel}%`,
      `Locale: ${info.locale}`,
    ].join("\n");
    return { content: [{ type: "text", text }] };
  }
);

// ═══════════════════════════════════════════════════════════════════
// VISION — Screenshot + UI Tree
// ═══════════════════════════════════════════════════════════════════

server.tool(
  "screenshot",
  "Take a screenshot of the Android device screen. Returns the image so the AI can see what's on screen.",
  {},
  async () => {
    const { base64, path } = await adb.takeScreenshot(device());
    return {
      content: [
        { type: "image", data: base64, mimeType: "image/png" },
        { type: "text", text: `Screenshot saved to ${path}` },
      ],
    };
  }
);

server.tool(
  "get_ui_tree",
  "Dump the current UI hierarchy (accessibility tree). Returns all visible elements with their text, IDs, classes, and bounds. Also detects blocking dialogs and keyboard state.",
  {},
  async () => {
    const xml = await adb.dumpUiHierarchy(device());
    const nodes = adb.parseUiHierarchy(xml);

    // Detect blocking dialogs
    const dialog = diag.detectBlockingDialog(nodes);
    const dialogText = dialog
      ? `⚠️ BLOCKING DIALOG: [${dialog.type}] "${dialog.message}"\n   Actions: ${dialog.actions.join(", ")}\n\n`
      : "";

    // Clickable elements summary
    const clickable = adb.getClickableElements(nodes);
    const summary = clickable.length
      ? clickable.map((e) => `  • ${e.description} → tap(${e.x}, ${e.y})`).join("\n")
      : "  (no clickable elements found)";

    // All visible elements
    const allElements = nodes
      .filter((n) => n.text || n.contentDesc || n.resourceId)
      .map((n) =>
        `  [${n.className.split(".").pop()}] text="${n.text}" desc="${n.contentDesc}" id="${n.resourceId}" clickable=${n.clickable} bounds=[${n.bounds.x1},${n.bounds.y1}][${n.bounds.x2},${n.bounds.y2}]`
      )
      .join("\n");

    const activity = await adb.getCurrentActivity(device()).catch(() => "unknown");

    return {
      content: [{
        type: "text",
        text: `Activity: ${activity}\n${dialogText}Clickable elements:\n${summary}\n\nAll visible elements:\n${allElements}`,
      }],
    };
  }
);

// ═══════════════════════════════════════════════════════════════════
// INTERACTION — Tap, Swipe, Type, Keys
// ═══════════════════════════════════════════════════════════════════

server.tool(
  "tap",
  "Tap on a screen coordinate. Returns what changed on screen after tapping.",
  {
    x: z.number().describe("X coordinate"),
    y: z.number().describe("Y coordinate"),
    observe: z.boolean().optional().describe("Auto-verify what changed after tap (default: true). Set false for rapid sequences."),
  },
  async ({ x, y, observe }) => {
    const result = await state.withVerification(
      device(),
      async () => { await adb.tap(device(), x, y); return `Tapped at (${x}, ${y})`; },
      { observe: observe ?? true }
    );
    return verifiedResponse(result.actionResult, result.diff);
  }
);

server.tool(
  "tap_element",
  "Tap an element by text, ID, class, or combination. Supports auto-scroll to find off-screen elements. Returns what changed after tapping.",
  {
    text: z.string().optional().describe("Text or content description to match"),
    resource_id: z.string().optional().describe("Resource ID to match (full or short form)"),
    class_name: z.string().optional().describe("Class name filter (e.g. 'Button', 'EditText')"),
    near_text: z.string().optional().describe("Find element nearest to another element with this text (disambiguation)"),
    index: z.number().optional().describe("If multiple matches, pick the Nth one (0-based)"),
    exact: z.boolean().optional().describe("Require exact text match (default: partial)"),
    scroll_to_find: z.boolean().optional().describe("Auto-scroll to find the element if not visible (default: false)"),
    observe: z.boolean().optional().describe("Auto-verify what changed (default: true)"),
  },
  async ({ text, resource_id, class_name, near_text, index, exact, scroll_to_find, observe }) => {
    const query: finder.ElementQuery = {
      text: text ?? undefined,
      resourceId: resource_id ?? undefined,
      className: class_name ?? undefined,
      nearText: near_text ?? undefined,
      index: index ?? undefined,
      exact: exact ?? false,
      scrollToFind: scroll_to_find ?? false,
    };

    const { element, scrolled } = await finder.findElement(device(), query);

    if (!element) {
      const queryDesc = [
        text && `text="${text}"`,
        resource_id && `id="${resource_id}"`,
        class_name && `class="${class_name}"`,
      ].filter(Boolean).join(", ");
      return {
        content: [{
          type: "text",
          text: `Element not found (${queryDesc})${scrolled ? " even after scrolling" : ""}. Use get_ui_tree to see available elements.`,
        }],
        isError: true,
      };
    }

    const scrollNote = scrolled ? " (scrolled to find)" : "";
    const result = await state.withVerification(
      device(),
      async () => {
        await adb.tap(device(), element.x, element.y);
        return `Tapped "${element.description}"${scrollNote} via ${element.matchStrategy}`;
      },
      { observe: observe ?? true }
    );
    return verifiedResponse(result.actionResult, result.diff);
  }
);

server.tool(
  "long_press",
  "Long press on a screen coordinate. Returns what changed.",
  {
    x: z.number().describe("X coordinate"),
    y: z.number().describe("Y coordinate"),
    duration_ms: z.number().optional().describe("Duration in ms (default: 1000)"),
    observe: z.boolean().optional().describe("Auto-verify (default: true)"),
  },
  async ({ x, y, duration_ms, observe }) => {
    const dur = duration_ms ?? 1000;
    const result = await state.withVerification(
      device(),
      async () => { await adb.longPress(device(), x, y, dur); return `Long pressed at (${x}, ${y}) for ${dur}ms`; },
      { observe: observe ?? true }
    );
    return verifiedResponse(result.actionResult, result.diff);
  }
);

server.tool(
  "swipe",
  "Swipe from one point to another on screen. Returns what changed.",
  {
    x1: z.number().describe("Start X"),
    y1: z.number().describe("Start Y"),
    x2: z.number().describe("End X"),
    y2: z.number().describe("End Y"),
    duration_ms: z.number().optional().describe("Duration in ms (default: 300)"),
    observe: z.boolean().optional().describe("Auto-verify (default: true)"),
  },
  async ({ x1, y1, x2, y2, duration_ms, observe }) => {
    const result = await state.withVerification(
      device(),
      async () => {
        await adb.swipe(device(), x1, y1, x2, y2, duration_ms ?? 300);
        return `Swiped from (${x1},${y1}) to (${x2},${y2})`;
      },
      { observe: observe ?? true }
    );
    return verifiedResponse(result.actionResult, result.diff);
  }
);

server.tool(
  "scroll",
  "Scroll the screen in a direction. Returns what changed.",
  {
    direction: z.enum(["up", "down", "left", "right"]).describe("Scroll direction"),
    distance: z.number().optional().describe("Scroll distance as fraction of screen (0-1, default: 0.5)"),
    observe: z.boolean().optional().describe("Auto-verify (default: true)"),
  },
  async ({ direction, distance, observe }) => {
    const result = await state.withVerification(
      device(),
      async () => { await adb.scroll(device(), direction, distance ?? 0.5); return `Scrolled ${direction}`; },
      { observe: observe ?? true }
    );
    return verifiedResponse(result.actionResult, result.diff);
  }
);

server.tool(
  "type_text",
  "Type text into the currently focused input field. Optionally clear the field first.",
  {
    text: z.string().describe("Text to type"),
    clear_first: z.boolean().optional().describe("Clear the field before typing (select all + delete). Default: false"),
    observe: z.boolean().optional().describe("Auto-verify (default: true)"),
  },
  async ({ text, clear_first, observe }) => {
    const result = await state.withVerification(
      device(),
      async () => {
        if (clear_first) {
          // Select all (Ctrl+A) then delete
          await adb.pressKey(device(), "KEYCODE_MOVE_HOME");
          await adb.shell(device(), "input keycombination 113 29"); // Ctrl+A
          await new Promise((r) => setTimeout(r, 100));
          await adb.pressKey(device(), "KEYCODE_DEL");
          await new Promise((r) => setTimeout(r, 100));
        }
        await adb.inputText(device(), text);
        return `${clear_first ? "Cleared field and typed" : "Typed"}: "${text}"`;
      },
      { observe: observe ?? true }
    );
    return verifiedResponse(result.actionResult, result.diff);
  }
);

server.tool(
  "press_key",
  "Press a hardware/system key. Common keys: HOME, BACK, RECENTS, ENTER, DELETE, TAB, VOLUME_UP, VOLUME_DOWN, POWER, DPAD_UP/DOWN/LEFT/RIGHT",
  {
    key: z.string().describe('Key name (e.g. "BACK", "HOME", "ENTER") or Android keycode'),
    observe: z.boolean().optional().describe("Auto-verify (default: true)"),
  },
  async ({ key, observe }) => {
    const keycode =
      (adb.KEYCODES as Record<string, string>)[key.toUpperCase()] ||
      (key.startsWith("KEYCODE_") ? key : `KEYCODE_${key.toUpperCase()}`);
    const result = await state.withVerification(
      device(),
      async () => { await adb.pressKey(device(), keycode); return `Pressed key: ${keycode}`; },
      { observe: observe ?? true }
    );
    return verifiedResponse(result.actionResult, result.diff);
  }
);

// ═══════════════════════════════════════════════════════════════════
// SMART FIND (without tapping)
// ═══════════════════════════════════════════════════════════════════

server.tool(
  "find_element",
  "Find elements on screen by text, ID, class, or combination. Returns matching elements with coordinates. Does NOT tap — use tap_element to find and tap.",
  {
    text: z.string().optional().describe("Text or content description to match"),
    resource_id: z.string().optional().describe("Resource ID to match"),
    class_name: z.string().optional().describe("Class name filter"),
    near_text: z.string().optional().describe("Find elements nearest to another element with this text"),
    scroll_to_find: z.boolean().optional().describe("Auto-scroll to find (default: false)"),
  },
  async ({ text, resource_id, class_name, near_text, scroll_to_find }) => {
    if (scroll_to_find) {
      const { element, scrolled } = await finder.findElement(device(), {
        text: text ?? undefined,
        resourceId: resource_id ?? undefined,
        className: class_name ?? undefined,
        nearText: near_text ?? undefined,
        scrollToFind: true,
      });
      if (!element) {
        return { content: [{ type: "text", text: `No elements found${scrolled ? " (scrolled through screen)" : ""}` }], isError: true };
      }
      return { content: [{ type: "text", text: `Found: ${element.description} → tap(${element.x}, ${element.y})` }] };
    }

    const xml = await adb.dumpUiHierarchy(device());
    const nodes = adb.parseUiHierarchy(xml);
    const results = finder.findElements(nodes, {
      text: text ?? undefined,
      resourceId: resource_id ?? undefined,
      className: class_name ?? undefined,
      nearText: near_text ?? undefined,
    });

    if (results.length === 0) {
      return { content: [{ type: "text", text: "No matching elements found" }], isError: true };
    }

    const list = results.slice(0, 10).map((e, i) => `  ${i}. ${e.description} → tap(${e.x}, ${e.y})`).join("\n");
    return { content: [{ type: "text", text: `Found ${results.length} element(s):\n${list}` }] };
  }
);

// ═══════════════════════════════════════════════════════════════════
// WAIT / SYNC
// ═══════════════════════════════════════════════════════════════════

server.tool(
  "wait_for",
  "Wait for a condition on screen. Supports waiting for: element to appear, element to disappear, specific activity, or UI to settle (idle).",
  {
    condition: z.enum(["element_visible", "element_gone", "activity", "idle"]).describe("What to wait for"),
    text: z.string().optional().describe("Element text (for element_visible/element_gone)"),
    resource_id: z.string().optional().describe("Element resource ID (for element_visible/element_gone)"),
    activity: z.string().optional().describe("Activity name (for activity condition)"),
    timeout_ms: z.number().optional().describe("Max wait time in ms (default: 10000)"),
  },
  async ({ condition, text, resource_id, activity, timeout_ms }) => {
    const timeout = timeout_ms ?? 10000;
    const interval = 800;
    const start = Date.now();

    while (Date.now() - start < timeout) {
      if (condition === "idle") {
        const settled = await state.waitForIdle(device(), timeout - (Date.now() - start));
        return {
          content: [{ type: "text", text: `UI settled after ${Date.now() - start}ms. Activity: ${settled.activity}` }],
        };
      }

      if (condition === "activity") {
        const current = await adb.getCurrentActivity(device()).catch(() => "unknown");
        if (activity && current.includes(activity)) {
          return { content: [{ type: "text", text: `Activity "${current}" matched after ${Date.now() - start}ms` }] };
        }
      }

      if (condition === "element_visible" || condition === "element_gone") {
        const xml = await adb.dumpUiHierarchy(device());
        const nodes = adb.parseUiHierarchy(xml);
        const results = finder.findElements(nodes, {
          text: text ?? undefined,
          resourceId: resource_id ?? undefined,
        });
        const found = results.length > 0;

        if (condition === "element_visible" && found) {
          return {
            content: [{ type: "text", text: `Element "${results[0]!.description}" appeared after ${Date.now() - start}ms at (${results[0]!.x}, ${results[0]!.y})` }],
          };
        }
        if (condition === "element_gone" && !found) {
          return {
            content: [{ type: "text", text: `Element with "${text || resource_id}" disappeared after ${Date.now() - start}ms` }],
          };
        }
      }

      await new Promise((r) => setTimeout(r, interval));
    }

    return {
      content: [{ type: "text", text: `Condition "${condition}" not met after ${timeout}ms` }],
      isError: true,
    };
  }
);

// ═══════════════════════════════════════════════════════════════════
// DIAGNOSTICS
// ═══════════════════════════════════════════════════════════════════

server.tool(
  "diagnose",
  "Run a full diagnostic check on the device. Checks: connection, screen state, lock state, blocking dialogs, keyboard visibility, battery. Use when things aren't working as expected.",
  {},
  async () => {
    const d = await diag.diagnoseDevice(device());

    const lines = [
      `Device: ${d.model || "unknown"} (Android ${d.androidVersion || "unknown"})`,
      `Screen: ${d.screenOn ? "ON" : "OFF"} | Locked: ${d.unlocked ? "No" : "YES"}`,
      `Activity: ${d.currentActivity}`,
      `Keyboard: ${d.keyboardVisible ? "Visible" : "Hidden"}`,
      `Battery: ${d.batteryLevel !== null ? `${d.batteryLevel}%` : "unknown"}`,
      `WiFi: ${d.wifiConnected === null ? "unknown" : d.wifiConnected ? "Connected" : "Disconnected"}`,
    ];

    if (d.blockingDialog) {
      lines.push(``, `⚠️ BLOCKING DIALOG [${d.blockingDialog.type}]:`);
      lines.push(`  "${d.blockingDialog.message}"`);
      lines.push(`  Actions: ${d.blockingDialog.actions.join(", ")}`);
    }

    if (d.issues.length > 0) {
      lines.push(``, `Issues:`);
      for (const issue of d.issues) {
        const icon = issue.severity === "error" ? "❌" : issue.severity === "warning" ? "⚠️" : "ℹ️";
        lines.push(`  ${icon} ${issue.message}`);
        lines.push(`     → ${issue.recoveryHint}`);
      }
    } else {
      lines.push(``, `✅ No issues detected`);
    }

    return { content: [{ type: "text", text: lines.join("\n") }] };
  }
);

// ═══════════════════════════════════════════════════════════════════
// APP MANAGEMENT
// ═══════════════════════════════════════════════════════════════════

server.tool(
  "launch_app",
  "Launch an app by package name. Returns what appeared on screen.",
  {
    package_name: z.string().describe("Android package name (e.g. com.example.app)"),
    observe: z.boolean().optional().describe("Auto-verify (default: true)"),
  },
  async ({ package_name, observe }) => {
    const result = await state.withVerification(
      device(),
      async () => { await adb.launchApp(device(), package_name); return `Launched ${package_name}`; },
      { observe: observe ?? true, settleMs: 1000 }
    );
    return verifiedResponse(result.actionResult, result.diff);
  }
);

server.tool(
  "stop_app",
  "Force stop an app",
  { package_name: z.string().describe("Android package name") },
  async ({ package_name }) => {
    await adb.forceStopApp(device(), package_name);
    return { content: [{ type: "text", text: `Force stopped ${package_name}` }] };
  }
);

server.tool(
  "current_app",
  "Get the currently active app/activity on screen",
  {},
  async () => {
    const activity = await adb.getCurrentActivity(device());
    return { content: [{ type: "text", text: `Current activity: ${activity}` }] };
  }
);

server.tool(
  "list_apps",
  "List installed apps on the device",
  {
    all: z.boolean().optional().describe("Include system apps (default: false, only user apps)"),
  },
  async ({ all }) => {
    const packages = await adb.listInstalledPackages(device(), !(all ?? false));
    return {
      content: [{ type: "text", text: `Installed apps (${packages.length}):\n${packages.join("\n")}` }],
    };
  }
);

server.tool(
  "install_apk",
  "Install an APK file onto the device",
  { apk_path: z.string().describe("Local path to the APK file") },
  async ({ apk_path }) => {
    const result = await adb.installApk(device(), apk_path);
    return { content: [{ type: "text", text: result }] };
  }
);

// ═══════════════════════════════════════════════════════════════════
// UTILITY
// ═══════════════════════════════════════════════════════════════════

server.tool(
  "screen_size",
  "Get the screen resolution of the device",
  {},
  async () => {
    const size = await adb.getScreenSize(device());
    return { content: [{ type: "text", text: `Screen size: ${size.width}x${size.height}` }] };
  }
);

server.tool(
  "adb_shell",
  "Run a raw ADB shell command on the device. Use for advanced operations not covered by other tools.",
  { command: z.string().describe("Shell command to execute on device") },
  async ({ command }) => {
    const output = await adb.shell(device(), command);
    return { content: [{ type: "text", text: output || "(no output)" }] };
  }
);

// ═══════════════════════════════════════════════════════════════════
// APP KNOWLEDGE — learn, remember, and recall app structure
// ═══════════════════════════════════════════════════════════════════

server.tool(
  "explore_app",
  "Auto-explore the current app: navigate screens by tapping clickable elements, map the app's structure (screens, elements, navigation paths). Builds a persistent app map that survives across sessions. Run this before testing to understand the app.",
  {
    max_screens: z.number().optional().describe("Max new screens to discover (default: 10)"),
    max_depth: z.number().optional().describe("Max navigation depth (default: 3)"),
  },
  async ({ max_screens, max_depth }) => {
    // Get current app package
    const activity = await adb.getCurrentActivity(device());
    const packageName = activity.split("/")[0] || activity;

    // Load or create app map
    let map = await appMap.loadAppMap(packageName);
    if (!map) {
      map = appMap.createAppMap(packageName);
    }

    const result = await appMap.autoExplore(
      device(),
      map,
      max_screens ?? 10,
      max_depth ?? 3
    );

    await appMap.saveAppMap(map);

    return {
      content: [{
        type: "text",
        text: `${result.summary}\n\nApp map saved. Use get_app_map to see the full map.`,
      }],
    };
  }
);

server.tool(
  "learn_screen",
  "Teach the AI about the current screen. Captures the screen's elements and saves them to the app map with your labels and descriptions. Use this to manually annotate important screens.",
  {
    label: z.string().describe("Human-friendly screen name (e.g. 'Login Screen', 'Product Detail')"),
    description: z.string().optional().describe("What this screen is for"),
    notes: z.string().optional().describe("Any additional notes about this screen's behavior"),
  },
  async ({ label, description, notes }) => {
    const activity = await adb.getCurrentActivity(device());
    const packageName = activity.split("/")[0] || activity;

    let map = await appMap.loadAppMap(packageName);
    if (!map) {
      map = appMap.createAppMap(packageName);
    }

    const { screenInfo, isNew } = await appMap.exploreCurrentScreen(
      device(),
      map,
      label,
      description ?? undefined
    );

    if (notes) {
      map.notes.push(`[${label}] ${notes}`);
    }

    await appMap.saveAppMap(map);

    return {
      content: [{
        type: "text",
        text: `${isNew ? "Learned new" : "Updated"} screen: "${label}" (${activity})\n` +
          `Elements: ${screenInfo.elements.length} (${screenInfo.elements.filter(e => e.clickable).length} clickable)\n` +
          `App map saved with ${Object.keys(map.screens).length} total screens.`,
      }],
    };
  }
);

server.tool(
  "teach_element",
  "Annotate what a specific element does. Finds the element and saves a purpose description to the app map.",
  {
    text: z.string().optional().describe("Element text to find"),
    resource_id: z.string().optional().describe("Element resource ID to find"),
    purpose: z.string().describe("What this element does (e.g. 'Submits the login form', 'Opens the user profile')"),
  },
  async ({ text, resource_id, purpose }) => {
    const activity = await adb.getCurrentActivity(device());
    const packageName = activity.split("/")[0] || activity;

    let map = await appMap.loadAppMap(packageName);
    if (!map) {
      return { content: [{ type: "text", text: "No app map exists. Use explore_app or learn_screen first." }], isError: true };
    }

    const screen = map.screens[activity];
    if (!screen) {
      return { content: [{ type: "text", text: `Screen ${activity} not in app map. Use learn_screen first.` }], isError: true };
    }

    // Find the element
    const element = screen.elements.find((e) => {
      if (text) {
        const lower = text.toLowerCase();
        return e.text.toLowerCase().includes(lower) || e.contentDesc.toLowerCase().includes(lower);
      }
      if (resource_id) {
        return e.resourceId === resource_id || e.resourceId.endsWith(`:id/${resource_id}`);
      }
      return false;
    });

    if (!element) {
      return { content: [{ type: "text", text: `Element not found in the saved screen map.` }], isError: true };
    }

    element.purpose = purpose;
    await appMap.saveAppMap(map);

    const label = element.text || element.contentDesc || element.resourceId;
    return {
      content: [{ type: "text", text: `Annotated "${label}": ${purpose}` }],
    };
  }
);

server.tool(
  "teach_flow",
  "Define a user flow / test scenario for the app. A flow is a named sequence of steps that describe a user journey.",
  {
    name: z.string().describe("Flow name (e.g. 'Login Flow', 'Add to Cart')"),
    description: z.string().describe("What this flow tests or accomplishes"),
    steps: z.array(z.object({
      screen: z.string().describe("Screen activity or label"),
      action: z.string().describe("What to do (e.g. 'tap Sign In', 'type email', 'scroll down')"),
      description: z.string().describe("Human description of this step"),
    })).describe("Ordered steps in the flow"),
  },
  async ({ name, description, steps }) => {
    // Try to find the package from existing maps or current app
    const activity = await adb.getCurrentActivity(device()).catch(() => "unknown");
    const packageName = activity.split("/")[0] || "unknown";

    let map = await appMap.loadAppMap(packageName);
    if (!map) {
      map = appMap.createAppMap(packageName);
    }

    // Remove existing flow with same name
    map.flows = map.flows.filter((f) => f.name !== name);

    map.flows.push({
      name,
      description,
      steps: steps.map((s) => ({
        screenActivity: s.screen,
        action: s.action,
        description: s.description,
      })),
    });

    await appMap.saveAppMap(map);

    return {
      content: [{
        type: "text",
        text: `Saved flow "${name}" (${steps.length} steps) to ${packageName} app map.`,
      }],
    };
  }
);

server.tool(
  "get_app_map",
  "Get the complete knowledge map for an app. Shows all known screens, elements, navigation paths, flows, and notes. Use this before testing to understand the app.",
  {
    package_name: z.string().optional().describe("Package name (default: current foreground app)"),
  },
  async ({ package_name }) => {
    let pkg = package_name;
    if (!pkg) {
      const activity = await adb.getCurrentActivity(device()).catch(() => "unknown");
      pkg = activity.split("/")[0] || activity;
    }

    const map = await appMap.loadAppMap(pkg!);
    if (!map) {
      return {
        content: [{
          type: "text",
          text: `No app map found for ${pkg}. Use explore_app to auto-discover or learn_screen to manually teach.`,
        }],
      };
    }

    return { content: [{ type: "text", text: appMap.formatAppMap(map) }] };
  }
);

server.tool(
  "get_screen_knowledge",
  "Get detailed knowledge about the current screen from the app map. Shows all known elements, their purposes, and navigation options.",
  {},
  async () => {
    const activity = await adb.getCurrentActivity(device());
    const packageName = activity.split("/")[0] || activity;

    const map = await appMap.loadAppMap(packageName);
    if (!map) {
      return { content: [{ type: "text", text: `No app map for ${packageName}. Current activity: ${activity}` }] };
    }

    const screen = map.screens[activity];
    if (!screen) {
      return {
        content: [{
          type: "text",
          text: `Screen ${activity} not in app map (${Object.keys(map.screens).length} screens known). Use learn_screen to add it.`,
        }],
      };
    }

    return { content: [{ type: "text", text: appMap.formatScreenInfo(screen) }] };
  }
);

server.tool(
  "list_known_apps",
  "List all apps that have been explored/learned. Shows which apps have app maps saved.",
  {},
  async () => {
    const apps = await appMap.listAppMaps();
    if (apps.length === 0) {
      return { content: [{ type: "text", text: "No app maps saved yet. Use explore_app or learn_screen to start learning an app." }] };
    }

    const details: string[] = [];
    for (const pkg of apps) {
      const map = await appMap.loadAppMap(pkg);
      if (map) {
        details.push(
          `  ${map.appName} (${pkg}) — ${Object.keys(map.screens).length} screens, ${map.flows.length} flows`
        );
      }
    }
    return { content: [{ type: "text", text: `Known apps:\n${details.join("\n")}` }] };
  }
);

server.tool(
  "add_app_note",
  "Add a behavioral note to an app's knowledge map. Use for things like 'login requires 2FA on first launch' or 'settings page crashes on Android 12'.",
  {
    note: z.string().describe("Note about the app's behavior"),
    package_name: z.string().optional().describe("Package name (default: current app)"),
  },
  async ({ note, package_name }) => {
    let pkg = package_name;
    if (!pkg) {
      const activity = await adb.getCurrentActivity(device()).catch(() => "unknown");
      pkg = activity.split("/")[0] || activity;
    }

    let map = await appMap.loadAppMap(pkg!);
    if (!map) {
      map = appMap.createAppMap(pkg!);
    }

    map.notes.push(`[${new Date().toISOString().split("T")[0]}] ${note}`);
    await appMap.saveAppMap(map);

    return { content: [{ type: "text", text: `Note added to ${pkg} app map.` }] };
  }
);

// ═══════════════════════════════════════════════════════════════════
// MCP RESOURCES — persistent context for AI
// ═══════════════════════════════════════════════════════════════════

server.resource(
  "screen_state",
  "android://device/screen",
  { description: "Current screen state: activity, visible elements, and any blocking dialogs. Updated after every action." },
  async () => {
    const lastState = state.getLastState();
    if (!lastState) {
      return {
        contents: [{
          uri: "android://device/screen",
          text: "No screen state captured yet. Use screenshot or get_ui_tree first.",
          mimeType: "text/plain",
        }],
      };
    }

    const elements = lastState.elements
      .filter((n) => n.text || n.contentDesc || n.resourceId)
      .map((n) => `${n.text || n.contentDesc || n.resourceId} [${n.className.split(".").pop()}]`)
      .join(", ");

    return {
      contents: [{
        uri: "android://device/screen",
        text: `Activity: ${lastState.activity}\nElements: ${elements}\nCaptured: ${new Date(lastState.timestamp).toISOString()}`,
        mimeType: "text/plain",
      }],
    };
  }
);

server.resource(
  "app_knowledge",
  new ResourceTemplate("android://app/{packageName}/map", { list: undefined }),
  { description: "Complete app knowledge map — screens, elements, flows, notes" },
  async (uri, params) => {
    const packageName = params.packageName as string;
    const map = await appMap.loadAppMap(packageName);
    return {
      contents: [{
        uri: uri.href,
        text: map ? appMap.formatAppMap(map) : `No app map for ${packageName}`,
        mimeType: "text/plain",
      }],
    };
  }
);

// ═══════════════════════════════════════════════════════════════════
// MCP PROMPTS — AI playbooks for common workflows
// ═══════════════════════════════════════════════════════════════════

for (const [key, prompt] of Object.entries(PROMPTS)) {
  const argSchemaEntries: Record<string, any> = {};
  for (const arg of prompt.arguments) {
    argSchemaEntries[arg.name] = z.string().optional().describe(arg.description);
  }

  server.prompt(
    prompt.name,
    prompt.description,
    argSchemaEntries,
    (args: Record<string, string>) => {
      const messages = prompt.getMessages(args);
      return { messages };
    }
  );
}

// ═══════════════════════════════════════════════════════════════════
// START SERVER
// ═══════════════════════════════════════════════════════════════════

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("DroidPilot MCP server v0.4.0 running on stdio");
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
