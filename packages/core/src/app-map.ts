/**
 * App Knowledge Engine — learns and remembers app structure.
 *
 * Builds an "App Map" by crawling an app: every screen, its elements,
 * navigation paths between screens, and behavioral notes.
 *
 * The map persists to disk as JSON so knowledge survives across sessions.
 */

import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import * as adb from "./adb.js";

// ─── Types ─────────────────────────────────────────────────────────

export interface AppMap {
  packageName: string;
  appName: string;
  version: string;
  createdAt: string;
  updatedAt: string;
  screens: Record<string, ScreenInfo>;
  flows: Flow[];
  notes: string[];
}

export interface ScreenInfo {
  /** Activity or fragment identifier */
  activityName: string;
  /** Human-friendly label (e.g. "Login Screen", "Home Feed") */
  label: string;
  /** What this screen is for */
  description: string;
  /** All elements captured on this screen */
  elements: ScreenElement[];
  /** Which screens this screen can navigate to */
  navigatesTo: Navigation[];
  /** Number of times this screen has been visited during exploration */
  visitCount: number;
  /** Screenshot path from last visit */
  lastScreenshot: string | null;
  /** Last time this screen was observed */
  lastSeen: string;
}

export interface ScreenElement {
  text: string;
  contentDesc: string;
  resourceId: string;
  className: string;
  clickable: boolean;
  bounds: string;
  /** What this element does, learned over time */
  purpose: string;
}

export interface Navigation {
  /** How to get there (element to tap, gesture, etc.) */
  action: string;
  /** What screen it leads to */
  targetActivity: string;
  /** Human description */
  description: string;
}

export interface Flow {
  /** e.g. "Login Flow", "Checkout Flow" */
  name: string;
  description: string;
  steps: FlowStep[];
}

export interface FlowStep {
  screenActivity: string;
  action: string;
  description: string;
}

// ─── Storage ───────────────────────────────────────────────────────

const APP_MAPS_DIR = path.join(os.homedir(), ".droidpilot", "app-maps");

async function ensureDir(): Promise<void> {
  await fs.mkdir(APP_MAPS_DIR, { recursive: true });
}

function mapPath(packageName: string): string {
  return path.join(APP_MAPS_DIR, `${packageName}.json`);
}

export async function loadAppMap(packageName: string): Promise<AppMap | null> {
  await ensureDir();
  try {
    const data = await fs.readFile(mapPath(packageName), "utf-8");
    return JSON.parse(data) as AppMap;
  } catch {
    return null;
  }
}

export async function saveAppMap(appMap: AppMap): Promise<string> {
  await ensureDir();
  appMap.updatedAt = new Date().toISOString();
  const filePath = mapPath(appMap.packageName);
  await fs.writeFile(filePath, JSON.stringify(appMap, null, 2));
  return filePath;
}

export async function listAppMaps(): Promise<string[]> {
  await ensureDir();
  const files = await fs.readdir(APP_MAPS_DIR);
  return files
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.replace(".json", ""));
}

export async function deleteAppMap(packageName: string): Promise<void> {
  await ensureDir();
  try {
    await fs.unlink(mapPath(packageName));
  } catch { /* ignore */ }
}

// ─── Map creation ──────────────────────────────────────────────────

export function createAppMap(packageName: string, appName?: string): AppMap {
  return {
    packageName,
    appName: appName || packageName,
    version: "1",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    screens: {},
    flows: [],
    notes: [],
  };
}

// ─── Screen capture → ScreenInfo ───────────────────────────────────

export function captureScreenInfo(
  activityName: string,
  nodes: adb.UiNode[],
  label?: string,
  description?: string
): ScreenInfo {
  const elements: ScreenElement[] = nodes
    .filter((n) => n.text || n.contentDesc || n.resourceId)
    .map((n) => ({
      text: n.text,
      contentDesc: n.contentDesc,
      resourceId: n.resourceId,
      className: n.className,
      clickable: n.clickable,
      bounds: `[${n.bounds.x1},${n.bounds.y1}][${n.bounds.x2},${n.bounds.y2}]`,
      purpose: "",
    }));

  return {
    activityName,
    label: label || activityName.split("/").pop()?.split(".").pop() || activityName,
    description: description || "",
    elements,
    navigatesTo: [],
    visitCount: 1,
    lastScreenshot: null,
    lastSeen: new Date().toISOString(),
  };
}

// ─── Exploration engine ────────────────────────────────────────────

export interface ExploreResult {
  screensVisited: number;
  screensNew: number;
  navigationsFound: number;
  summary: string;
}

/**
 * Explore the current screen: capture its state and add to app map.
 * Does NOT navigate away — just records what's here.
 */
export async function exploreCurrentScreen(
  serial: string | null,
  appMap: AppMap,
  label?: string,
  description?: string
): Promise<{ screenInfo: ScreenInfo; isNew: boolean }> {
  const activity = await adb.getCurrentActivity(serial).catch(() => "unknown");
  const xml = await adb.dumpUiHierarchy(serial);
  const nodes = adb.parseUiHierarchy(xml);

  const existing = appMap.screens[activity];
  const isNew = !existing;

  if (existing) {
    // Update existing screen
    existing.visitCount++;
    existing.lastSeen = new Date().toISOString();
    // Refresh elements
    existing.elements = captureScreenInfo(activity, nodes).elements;
    if (label) existing.label = label;
    if (description) existing.description = description;
    return { screenInfo: existing, isNew: false };
  }

  // New screen
  const screenInfo = captureScreenInfo(activity, nodes, label, description);
  appMap.screens[activity] = screenInfo;
  return { screenInfo, isNew: true };
}

/**
 * Auto-explore an app by tapping clickable elements and mapping screens.
 * Returns after visiting `maxScreens` new screens or exhausting options.
 */
export async function autoExplore(
  serial: string | null,
  appMap: AppMap,
  maxScreens = 10,
  maxDepth = 3
): Promise<ExploreResult> {
  let screensNew = 0;
  let navigationsFound = 0;
  const visited = new Set<string>();

  async function explore(depth: number): Promise<void> {
    if (depth > maxDepth || screensNew >= maxScreens) return;

    const activity = await adb.getCurrentActivity(serial).catch(() => "unknown");
    if (visited.has(activity + ":" + depth)) return;
    visited.add(activity + ":" + depth);

    // Capture this screen
    const { screenInfo, isNew } = await exploreCurrentScreen(serial, appMap);
    if (isNew) screensNew++;

    // Find clickable elements that might navigate to new screens
    const xml = await adb.dumpUiHierarchy(serial);
    const nodes = adb.parseUiHierarchy(xml);
    const clickables = nodes.filter(
      (n) => n.clickable && (n.text || n.contentDesc || n.resourceId)
    );

    for (const element of clickables) {
      if (screensNew >= maxScreens) break;

      const elementLabel = element.text || element.contentDesc || element.resourceId;
      const cx = Math.round((element.bounds.x1 + element.bounds.x2) / 2);
      const cy = Math.round((element.bounds.y1 + element.bounds.y2) / 2);

      // Tap the element
      await adb.tap(serial, cx, cy);
      await new Promise((r) => setTimeout(r, 1000)); // Wait for transition

      // Check what screen we're on now
      const newActivity = await adb.getCurrentActivity(serial).catch(() => "unknown");

      if (newActivity !== activity) {
        // We navigated to a new screen!
        navigationsFound++;

        // Record the navigation
        const alreadyMapped = screenInfo.navigatesTo.some(
          (n) => n.targetActivity === newActivity
        );
        if (!alreadyMapped) {
          screenInfo.navigatesTo.push({
            action: `tap "${elementLabel}" at (${cx}, ${cy})`,
            targetActivity: newActivity,
            description: `Tap ${elementLabel} → ${newActivity.split("/").pop()?.split(".").pop() || newActivity}`,
          });
        }

        // Recurse into the new screen
        await explore(depth + 1);

        // Go back
        await adb.pressKey(serial, "KEYCODE_BACK");
        await new Promise((r) => setTimeout(r, 800));

        // Verify we're back
        const backActivity = await adb.getCurrentActivity(serial).catch(() => "unknown");
        if (backActivity !== activity) {
          // Lost our place — stop exploring this branch
          break;
        }
      }
    }
  }

  await explore(0);

  const summary = [
    `Explored app: ${appMap.packageName}`,
    `Screens visited: ${visited.size} (${screensNew} new)`,
    `Navigations found: ${navigationsFound}`,
    `Total screens in map: ${Object.keys(appMap.screens).length}`,
  ].join("\n");

  return { screensVisited: visited.size, screensNew, navigationsFound, summary };
}

// ─── Formatters ────────────────────────────────────────────────────

export function formatAppMap(appMap: AppMap): string {
  const lines: string[] = [
    `App: ${appMap.appName} (${appMap.packageName})`,
    `Screens: ${Object.keys(appMap.screens).length} | Flows: ${appMap.flows.length}`,
    `Last updated: ${appMap.updatedAt}`,
    ``,
  ];

  // Screen list
  lines.push("Screens:");
  for (const [activity, screen] of Object.entries(appMap.screens)) {
    const clickableCount = screen.elements.filter((e) => e.clickable).length;
    const navCount = screen.navigatesTo.length;
    lines.push(`  ${screen.label} (${activity})`);
    if (screen.description) lines.push(`    ${screen.description}`);
    lines.push(`    Elements: ${screen.elements.length} (${clickableCount} clickable) | Navigates to: ${navCount} screens`);
    if (screen.navigatesTo.length > 0) {
      for (const nav of screen.navigatesTo) {
        lines.push(`      → ${nav.description}`);
      }
    }
  }

  // Flows
  if (appMap.flows.length > 0) {
    lines.push(``, `Flows:`);
    for (const flow of appMap.flows) {
      lines.push(`  ${flow.name}: ${flow.description}`);
      for (let i = 0; i < flow.steps.length; i++) {
        lines.push(`    ${i + 1}. ${flow.steps[i]!.description}`);
      }
    }
  }

  // Notes
  if (appMap.notes.length > 0) {
    lines.push(``, `Notes:`);
    for (const note of appMap.notes) {
      lines.push(`  • ${note}`);
    }
  }

  return lines.join("\n");
}

export function formatScreenInfo(screen: ScreenInfo): string {
  const lines = [
    `Screen: ${screen.label}`,
    `Activity: ${screen.activityName}`,
    `Description: ${screen.description || "(none)"}`,
    `Visited: ${screen.visitCount} times | Last seen: ${screen.lastSeen}`,
    ``,
    `Elements (${screen.elements.length}):`,
  ];

  for (const el of screen.elements) {
    const label = el.text || el.contentDesc || el.resourceId;
    const cls = el.className.split(".").pop();
    const purpose = el.purpose ? ` — ${el.purpose}` : "";
    lines.push(`  ${el.clickable ? "[TAP] " : "      "}${label} [${cls}]${purpose}`);
  }

  if (screen.navigatesTo.length > 0) {
    lines.push(``, `Navigation:`);
    for (const nav of screen.navigatesTo) {
      lines.push(`  ${nav.action} → ${nav.description}`);
    }
  }

  return lines.join("\n");
}
