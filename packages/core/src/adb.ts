import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

const exec = promisify(execFile);

const ADB = process.env.ADB_PATH || "adb";
const EXEC_TIMEOUT = 15_000;

// ─── UI tree cache ─────────────────────────────────────────────────
let uiTreeCache: { xml: string; nodes: UiNode[]; timestamp: number } | null = null;
const UI_CACHE_TTL = 800; // ms

export interface AdbDevice {
  serial: string;
  state: string;
  model?: string;
  product?: string;
}

export interface UiNode {
  index: number;
  text: string;
  resourceId: string;
  className: string;
  contentDesc: string;
  clickable: boolean;
  bounds: { x1: number; y1: number; x2: number; y2: number };
  children: UiNode[];
}

export interface TapTarget {
  x: number;
  y: number;
  description: string;
}

// ─── Core ADB execution ────────────────────────────────────────────

function adbArgs(serial: string | null, args: string[]): string[] {
  return serial ? ["-s", serial, ...args] : args;
}

async function adb(
  serial: string | null,
  args: string[],
  timeout = EXEC_TIMEOUT
): Promise<string> {
  const { stdout } = await exec(ADB, adbArgs(serial, args), {
    timeout,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout.trim();
}

// ─── Device management ─────────────────────────────────────────────

export async function listDevices(): Promise<AdbDevice[]> {
  const output = await adb(null, ["devices", "-l"]);
  const lines = output.split("\n").slice(1); // skip header
  return lines
    .filter((l) => l.trim().length > 0)
    .map((line) => {
      const parts = line.trim().split(/\s+/);
      const serial = parts[0]!;
      const state = parts[1]!;
      const model = parts.find((p) => p.startsWith("model:"))?.split(":")[1];
      const product = parts
        .find((p) => p.startsWith("product:"))
        ?.split(":")[1];
      return { serial, state, model, product };
    });
}

export async function getScreenSize(
  serial: string | null
): Promise<{ width: number; height: number }> {
  const output = await adb(serial, ["shell", "wm", "size"]);
  const match = output.match(/(\d+)x(\d+)/);
  if (!match) throw new Error(`Could not parse screen size: ${output}`);
  return { width: parseInt(match[1]!, 10), height: parseInt(match[2]!, 10) };
}

// ─── Screenshot ────────────────────────────────────────────────────

export async function takeScreenshot(
  serial: string | null
): Promise<{ base64: string; path: string }> {
  const tmpDir = os.tmpdir();
  const localPath = path.join(tmpDir, `droidpilot-${Date.now()}.png`);

  // Use exec-out for single-command streaming (no temp files on device)
  try {
    const args = adbArgs(serial, ["exec-out", "screencap", "-p"]);
    const { stdout } = await exec(ADB, args, {
      timeout: EXEC_TIMEOUT,
      maxBuffer: 20 * 1024 * 1024,
      encoding: "buffer",
    });
    const buffer = stdout as unknown as Buffer;
    await fs.writeFile(localPath, buffer);
    const base64 = buffer.toString("base64");
    return { base64, path: localPath };
  } catch {
    // Fallback: some devices don't support exec-out well
    const remotePath = "/sdcard/droidpilot-screenshot.png";
    await adb(serial, ["shell", "screencap", "-p", remotePath]);
    await adb(serial, ["pull", remotePath, localPath]);
    await adb(serial, ["shell", "rm", remotePath]);
    const buffer = await fs.readFile(localPath);
    const base64 = buffer.toString("base64");
    return { base64, path: localPath };
  }
}

// ─── Input actions ─────────────────────────────────────────────────

export async function tap(
  serial: string | null,
  x: number,
  y: number
): Promise<void> {
  await adb(serial, ["shell", "input", "tap", String(x), String(y)]);
}

export async function longPress(
  serial: string | null,
  x: number,
  y: number,
  durationMs = 1000
): Promise<void> {
  await adb(serial, [
    "shell",
    "input",
    "swipe",
    String(x),
    String(y),
    String(x),
    String(y),
    String(durationMs),
  ]);
}

export async function swipe(
  serial: string | null,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  durationMs = 300
): Promise<void> {
  await adb(serial, [
    "shell",
    "input",
    "swipe",
    String(x1),
    String(y1),
    String(x2),
    String(y2),
    String(durationMs),
  ]);
}

export async function inputText(
  serial: string | null,
  text: string
): Promise<void> {
  // Check if text has problematic characters for `adb shell input text`
  const hasSpecialChars = /[^a-zA-Z0-9._\-]/.test(text);

  if (hasSpecialChars) {
    // Use clipboard approach: push text to clipboard via broadcast, then paste
    // This handles Unicode, spaces, special chars reliably
    try {
      // Set clipboard content using am broadcast
      await adb(serial, [
        "shell",
        `am broadcast -a clipper.set -e text '${text.replace(/'/g, "'\\''")}'`,
      ]);
      // Paste with Ctrl+V
      await adb(serial, ["shell", "input", "keyevent", "279"]); // KEYCODE_PASTE
    } catch {
      // Fallback: character-by-character for truly stubborn devices
      // First try standard escaped input
      const escaped = text.replace(/ /g, "%s").replace(/[&|<>'"(){}$\\;`!#~]/g, "\\$&");
      try {
        await adb(serial, ["shell", "input", "text", escaped]);
      } catch {
        // Last resort: type character by character
        for (const char of text) {
          if (char === " ") {
            await adb(serial, ["shell", "input", "text", "%s"]);
          } else {
            const escaped = char.replace(/[&|<>'"(){}$\\;`!#~]/g, "\\$&");
            await adb(serial, ["shell", "input", "text", escaped]);
          }
        }
      }
    }
  } else {
    await adb(serial, ["shell", "input", "text", text]);
  }
}

export async function pressKey(
  serial: string | null,
  keycode: string
): Promise<void> {
  await adb(serial, ["shell", "input", "keyevent", keycode]);
}

// Common keycodes
export const KEYCODES = {
  HOME: "KEYCODE_HOME",
  BACK: "KEYCODE_BACK",
  RECENTS: "KEYCODE_APP_SWITCH",
  POWER: "KEYCODE_POWER",
  VOLUME_UP: "KEYCODE_VOLUME_UP",
  VOLUME_DOWN: "KEYCODE_VOLUME_DOWN",
  ENTER: "KEYCODE_ENTER",
  DELETE: "KEYCODE_DEL",
  TAB: "KEYCODE_TAB",
  MENU: "KEYCODE_MENU",
  SEARCH: "KEYCODE_SEARCH",
  CAMERA: "KEYCODE_CAMERA",
  DPAD_UP: "KEYCODE_DPAD_UP",
  DPAD_DOWN: "KEYCODE_DPAD_DOWN",
  DPAD_LEFT: "KEYCODE_DPAD_LEFT",
  DPAD_RIGHT: "KEYCODE_DPAD_RIGHT",
  DPAD_CENTER: "KEYCODE_DPAD_CENTER",
} as const;

// ─── Directional swipe helpers ─────────────────────────────────────

export async function scroll(
  serial: string | null,
  direction: "up" | "down" | "left" | "right",
  distance = 0.5
): Promise<void> {
  const { width, height } = await getScreenSize(serial);
  const cx = Math.round(width / 2);
  const cy = Math.round(height / 2);
  const dx = Math.round(width * distance * 0.4);
  const dy = Math.round(height * distance * 0.4);

  const vectors: Record<string, [number, number, number, number]> = {
    up: [cx, cy + dy, cx, cy - dy],
    down: [cx, cy - dy, cx, cy + dy],
    left: [cx + dx, cy, cx - dx, cy],
    right: [cx - dx, cy, cx + dx, cy],
  };

  const [x1, y1, x2, y2] = vectors[direction]!;
  await swipe(serial, x1, y1, x2, y2, 400);
}

// ─── UI Hierarchy ──────────────────────────────────────────────────

export async function dumpUiHierarchy(
  serial: string | null,
  useCache = false
): Promise<string> {
  // Return cached result if fresh enough
  if (useCache && uiTreeCache && Date.now() - uiTreeCache.timestamp < UI_CACHE_TTL) {
    return uiTreeCache.xml;
  }

  const remotePath = "/sdcard/droidpilot-ui.xml";
  // Batch: dump + cat + rm in a single shell invocation
  const xml = await adb(serial, [
    "shell",
    `uiautomator dump ${remotePath} > /dev/null 2>&1 && cat ${remotePath} && rm -f ${remotePath}`,
  ]);

  // Update cache
  uiTreeCache = { xml, nodes: parseUiHierarchy(xml), timestamp: Date.now() };
  return xml;
}

export function getCachedUiNodes(): UiNode[] | null {
  if (uiTreeCache && Date.now() - uiTreeCache.timestamp < UI_CACHE_TTL) {
    return uiTreeCache.nodes;
  }
  return null;
}

export function invalidateUiCache(): void {
  uiTreeCache = null;
}

export function parseUiHierarchy(xml: string): UiNode[] {
  const nodes: UiNode[] = [];
  // Regex-based parser for flat extraction of interactive elements
  const nodeRegex =
    /<node\s+([^>]+)\/?>/g;
  let match;

  while ((match = nodeRegex.exec(xml)) !== null) {
    const attrs = match[1]!;
    const get = (name: string): string => {
      const m = attrs.match(new RegExp(`${name}="([^"]*)"`));
      return m ? m[1]! : "";
    };

    const boundsStr = get("bounds");
    const boundsMatch = boundsStr.match(
      /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/
    );

    if (!boundsMatch) continue;

    const node: UiNode = {
      index: parseInt(get("index") || "0", 10),
      text: get("text"),
      resourceId: get("resource-id"),
      className: get("class"),
      contentDesc: get("content-desc"),
      clickable: get("clickable") === "true",
      bounds: {
        x1: parseInt(boundsMatch[1]!, 10),
        y1: parseInt(boundsMatch[2]!, 10),
        x2: parseInt(boundsMatch[3]!, 10),
        y2: parseInt(boundsMatch[4]!, 10),
      },
      children: [],
    };

    nodes.push(node);
  }

  return nodes;
}

export function findElementByText(
  nodes: UiNode[],
  text: string,
  exact = false
): TapTarget | null {
  const lower = text.toLowerCase();
  const node = nodes.find((n) => {
    const nodeText = (n.text || n.contentDesc).toLowerCase();
    return exact ? nodeText === lower : nodeText.includes(lower);
  });
  if (!node) return null;
  return {
    x: Math.round((node.bounds.x1 + node.bounds.x2) / 2),
    y: Math.round((node.bounds.y1 + node.bounds.y2) / 2),
    description: `${node.text || node.contentDesc} [${node.className}]`,
  };
}

export function findElementByResourceId(
  nodes: UiNode[],
  resourceId: string
): TapTarget | null {
  const node = nodes.find(
    (n) =>
      n.resourceId === resourceId || n.resourceId.endsWith(`:id/${resourceId}`)
  );
  if (!node) return null;
  return {
    x: Math.round((node.bounds.x1 + node.bounds.x2) / 2),
    y: Math.round((node.bounds.y1 + node.bounds.y2) / 2),
    description: `${node.resourceId} [${node.className}]`,
  };
}

export function getClickableElements(nodes: UiNode[]): TapTarget[] {
  return nodes
    .filter((n) => n.clickable && (n.text || n.contentDesc || n.resourceId))
    .map((n) => ({
      x: Math.round((n.bounds.x1 + n.bounds.x2) / 2),
      y: Math.round((n.bounds.y1 + n.bounds.y2) / 2),
      description: `${n.text || n.contentDesc || n.resourceId} [${n.className}] bounds=[${n.bounds.x1},${n.bounds.y1}][${n.bounds.x2},${n.bounds.y2}]`,
    }));
}

// ─── App management ────────────────────────────────────────────────

export async function getCurrentActivity(
  serial: string | null
): Promise<string> {
  const output = await adb(serial, [
    "shell",
    "dumpsys",
    "activity",
    "activities",
  ]);
  const match = output.match(/mResumedActivity.*?{[^ ]+ [^ ]+ ([^ }]+)/);
  return match ? match[1]! : "unknown";
}

export async function launchApp(
  serial: string | null,
  packageName: string
): Promise<void> {
  await adb(serial, [
    "shell",
    "monkey",
    "-p",
    packageName,
    "-c",
    "android.intent.category.LAUNCHER",
    "1",
  ]);
}

export async function forceStopApp(
  serial: string | null,
  packageName: string
): Promise<void> {
  await adb(serial, ["shell", "am", "force-stop", packageName]);
}

export async function listInstalledPackages(
  serial: string | null,
  thirdPartyOnly = true
): Promise<string[]> {
  const args = thirdPartyOnly
    ? ["shell", "pm", "list", "packages", "-3"]
    : ["shell", "pm", "list", "packages"];
  const output = await adb(serial, args);
  return output
    .split("\n")
    .map((l) => l.replace("package:", "").trim())
    .filter(Boolean);
}

export async function installApk(
  serial: string | null,
  apkPath: string
): Promise<string> {
  return await adb(serial, ["install", "-r", apkPath], 120_000);
}

export async function uninstallApp(
  serial: string | null,
  packageName: string
): Promise<string> {
  return await adb(serial, ["uninstall", packageName]);
}

// ─── Shell command ─────────────────────────────────────────────────

export async function shell(
  serial: string | null,
  command: string
): Promise<string> {
  return await adb(serial, ["shell", command]);
}
