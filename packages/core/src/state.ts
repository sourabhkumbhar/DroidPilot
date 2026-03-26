/**
 * State capture and diffing engine.
 * Captures device state before/after actions and produces human-readable diffs
 * so the AI agent can understand what happened without a separate screenshot call.
 */

import * as adb from "./adb.js";

export interface DeviceState {
  activity: string;
  elements: adb.UiNode[];
  timestamp: number;
}

export interface StateDiff {
  activityChanged: boolean;
  previousActivity: string;
  currentActivity: string;
  addedElements: string[];
  removedElements: string[];
  summary: string;
}

// Last known state — cached for reuse
let lastState: DeviceState | null = null;

export function getLastState(): DeviceState | null {
  return lastState;
}

export async function captureState(serial: string | null): Promise<DeviceState> {
  const [activity, xml] = await Promise.all([
    adb.getCurrentActivity(serial).catch(() => "unknown"),
    adb.dumpUiHierarchy(serial).catch(() => ""),
  ]);

  const elements = xml ? adb.parseUiHierarchy(xml) : [];
  const state: DeviceState = { activity, elements, timestamp: Date.now() };
  lastState = state;
  return state;
}

function elementSignature(node: adb.UiNode): string {
  const label = node.text || node.contentDesc || node.resourceId;
  if (!label) return "";
  const cls = node.className.split(".").pop() || node.className;
  return `${label} [${cls}]`;
}

export function diffStates(before: DeviceState, after: DeviceState): StateDiff {
  const activityChanged = before.activity !== after.activity;

  const beforeSigs = new Set(before.elements.map(elementSignature).filter(Boolean));
  const afterSigs = new Set(after.elements.map(elementSignature).filter(Boolean));

  const addedElements = [...afterSigs].filter((s) => !beforeSigs.has(s));
  const removedElements = [...beforeSigs].filter((s) => !afterSigs.has(s));

  // Build human-readable summary
  const parts: string[] = [];

  if (activityChanged) {
    parts.push(`Screen changed: ${before.activity} → ${after.activity}`);
  }
  if (addedElements.length > 0) {
    const shown = addedElements.slice(0, 8);
    parts.push(`New elements: ${shown.join(", ")}${addedElements.length > 8 ? ` (+${addedElements.length - 8} more)` : ""}`);
  }
  if (removedElements.length > 0) {
    const shown = removedElements.slice(0, 5);
    parts.push(`Removed: ${shown.join(", ")}${removedElements.length > 5 ? ` (+${removedElements.length - 5} more)` : ""}`);
  }
  if (parts.length === 0) {
    parts.push("No visible changes detected");
  }

  return {
    activityChanged,
    previousActivity: before.activity,
    currentActivity: after.activity,
    addedElements,
    removedElements,
    summary: parts.join("\n"),
  };
}

/**
 * Wait for UI to settle (two consecutive identical dumps).
 * Returns the settled state.
 */
export async function waitForIdle(
  serial: string | null,
  timeoutMs = 3000,
  intervalMs = 300
): Promise<DeviceState> {
  const start = Date.now();
  let prevSigs: Set<string> | null = null;

  while (Date.now() - start < timeoutMs) {
    const state = await captureState(serial);
    const currentSigs = new Set(state.elements.map(elementSignature).filter(Boolean));

    if (prevSigs && setsEqual(prevSigs, currentSigs)) {
      return state;
    }
    prevSigs = currentSigs;
    await new Promise((r) => setTimeout(r, intervalMs));
  }

  // Timed out — return last captured state
  return lastState ?? await captureState(serial);
}

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

/**
 * Execute an action with automatic before/after state diff.
 * Returns the action result text plus the state diff summary.
 */
export async function withVerification(
  serial: string | null,
  actionFn: () => Promise<string>,
  options: { observe?: boolean; settleMs?: number } = {}
): Promise<{ actionResult: string; diff: StateDiff | null; afterState: DeviceState | null }> {
  const observe = options.observe ?? true;

  if (!observe) {
    const actionResult = await actionFn();
    return { actionResult, diff: null, afterState: null };
  }

  const before = await captureState(serial);
  const actionResult = await actionFn();

  // Wait a bit for UI to settle, then capture after state
  await new Promise((r) => setTimeout(r, options.settleMs ?? 400));
  const after = await captureState(serial);
  const diff = diffStates(before, after);

  return { actionResult, diff, afterState: after };
}
