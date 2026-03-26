/**
 * Device diagnostics and error recovery.
 * Detects common blockers and provides actionable recovery hints.
 */

import * as adb from "./adb.js";

export interface DeviceDiagnostics {
  connected: boolean;
  screenOn: boolean;
  unlocked: boolean;
  currentActivity: string;
  blockingDialog: BlockingDialog | null;
  keyboardVisible: boolean;
  batteryLevel: number | null;
  wifiConnected: boolean | null;
  androidVersion: string | null;
  model: string | null;
  issues: DiagnosticIssue[];
}

export interface BlockingDialog {
  type: "permission" | "crash" | "anr" | "system" | "unknown";
  title: string;
  message: string;
  actions: string[];
}

export interface DiagnosticIssue {
  severity: "error" | "warning" | "info";
  message: string;
  recoveryHint: string;
}

export interface DeviceInfo {
  serial: string;
  model: string;
  manufacturer: string;
  androidVersion: string;
  apiLevel: string;
  screenSize: { width: number; height: number };
  density: number;
  batteryLevel: number;
  locale: string;
}

// ─── Screen state detection ────────────────────────────────────────

async function isScreenOn(serial: string | null): Promise<boolean> {
  try {
    const output = await adb.shell(serial, "dumpsys power | grep 'Display Power'");
    return output.includes("state=ON");
  } catch {
    return true; // Assume on if check fails
  }
}

async function isUnlocked(serial: string | null): Promise<boolean> {
  try {
    const output = await adb.shell(serial, "dumpsys window | grep mDreamingLockscreen");
    return !output.includes("mDreamingLockscreen=true");
  } catch {
    return true;
  }
}

async function isKeyboardVisible(serial: string | null): Promise<boolean> {
  try {
    const output = await adb.shell(serial, "dumpsys input_method | grep mInputShown");
    return output.includes("mInputShown=true");
  } catch {
    return false;
  }
}

async function getBatteryLevel(serial: string | null): Promise<number | null> {
  try {
    const output = await adb.shell(serial, "dumpsys battery | grep level");
    const match = output.match(/level:\s*(\d+)/);
    return match ? parseInt(match[1]!, 10) : null;
  } catch {
    return null;
  }
}

async function isWifiConnected(serial: string | null): Promise<boolean | null> {
  try {
    const output = await adb.shell(serial, "dumpsys wifi | grep 'Wi-Fi is'");
    return output.includes("enabled");
  } catch {
    return null;
  }
}

// ─── Blocking dialog detection ─────────────────────────────────────

export function detectBlockingDialog(nodes: adb.UiNode[]): BlockingDialog | null {
  // Permission dialog patterns
  const permissionKeywords = ["allow", "deny", "while using", "only this time", "don't allow"];
  const hasPermissionUI = nodes.some(
    (n) => {
      const text = (n.text || n.contentDesc || "").toLowerCase();
      return permissionKeywords.some((kw) => text.includes(kw));
    }
  );
  if (hasPermissionUI) {
    const msgNode = nodes.find((n) => n.className.includes("TextView") && (n.text || "").length > 20);
    const actions = nodes
      .filter((n) => n.clickable && n.text)
      .map((n) => n.text);
    return {
      type: "permission",
      title: "Permission Request",
      message: msgNode?.text || "App is requesting a permission",
      actions,
    };
  }

  // Crash dialog
  const crashKeywords = ["has stopped", "keeps stopping", "isn't responding", "crash"];
  const crashNode = nodes.find((n) => {
    const text = (n.text || "").toLowerCase();
    return crashKeywords.some((kw) => text.includes(kw));
  });
  if (crashNode) {
    const actions = nodes.filter((n) => n.clickable && n.text).map((n) => n.text);
    return {
      type: crashNode.text?.toLowerCase().includes("responding") ? "anr" : "crash",
      title: "App Error",
      message: crashNode.text || "App encountered an error",
      actions,
    };
  }

  return null;
}

// ─── Full diagnostics ──────────────────────────────────────────────

export async function diagnoseDevice(serial: string | null): Promise<DeviceDiagnostics> {
  const issues: DiagnosticIssue[] = [];

  // Run checks in parallel
  const [screenOn, unlocked, keyboard, battery, wifi, activity] = await Promise.all([
    isScreenOn(serial),
    isUnlocked(serial),
    isKeyboardVisible(serial),
    getBatteryLevel(serial),
    isWifiConnected(serial),
    adb.getCurrentActivity(serial).catch(() => "unknown"),
  ]);

  let blockingDialog: BlockingDialog | null = null;
  let androidVersion: string | null = null;
  let model: string | null = null;

  try {
    androidVersion = await adb.shell(serial, "getprop ro.build.version.release");
    model = await adb.shell(serial, "getprop ro.product.model");
  } catch { /* ignore */ }

  // Check for blocking dialogs
  try {
    const xml = await adb.dumpUiHierarchy(serial);
    const nodes = adb.parseUiHierarchy(xml);
    blockingDialog = detectBlockingDialog(nodes);
  } catch { /* ignore */ }

  // Build issues list
  if (!screenOn) {
    issues.push({
      severity: "error",
      message: "Screen is OFF",
      recoveryHint: "Use press_key('POWER') to wake the device",
    });
  }

  if (!unlocked) {
    issues.push({
      severity: "error",
      message: "Device is locked",
      recoveryHint: "Use swipe(540, 1800, 540, 800) to swipe up and unlock, or press_key('MENU')",
    });
  }

  if (blockingDialog) {
    issues.push({
      severity: "warning",
      message: `Blocking dialog: ${blockingDialog.type} — "${blockingDialog.message}"`,
      recoveryHint: `Available actions: ${blockingDialog.actions.join(", ")}. Use tap_element to dismiss.`,
    });
  }

  if (battery !== null && battery < 10) {
    issues.push({
      severity: "warning",
      message: `Low battery: ${battery}%`,
      recoveryHint: "Device may shut down soon. Connect charger.",
    });
  }

  if (keyboard) {
    issues.push({
      severity: "info",
      message: "Keyboard is visible",
      recoveryHint: "An input field is focused. Use type_text to enter text or press_key('BACK') to dismiss.",
    });
  }

  return {
    connected: true,
    screenOn,
    unlocked,
    currentActivity: activity,
    blockingDialog,
    keyboardVisible: keyboard,
    batteryLevel: battery,
    wifiConnected: wifi,
    androidVersion,
    model,
    issues,
  };
}

// ─── Device info ───────────────────────────────────────────────────

export async function getDeviceInfo(serial: string | null): Promise<DeviceInfo> {
  const props = [
    "ro.product.model",
    "ro.product.manufacturer",
    "ro.build.version.release",
    "ro.build.version.sdk",
    "ro.sf.lcd_density",
    "persist.sys.locale",
  ];

  const results = await Promise.all(
    props.map((p) => adb.shell(serial, `getprop ${p}`).catch(() => "unknown"))
  );

  const [model, manufacturer, androidVersion, apiLevel, densityStr, locale] = results;

  const screenSize = await adb.getScreenSize(serial);
  const battery = await getBatteryLevel(serial);

  const devices = await adb.listDevices();
  const currentSerial = serial || devices[0]?.serial || "unknown";

  return {
    serial: currentSerial,
    model: model ?? "unknown",
    manufacturer: manufacturer ?? "unknown",
    androidVersion: androidVersion ?? "unknown",
    apiLevel: apiLevel ?? "unknown",
    screenSize,
    density: parseInt(densityStr ?? "0", 10) || 0,
    batteryLevel: battery ?? -1,
    locale: locale ?? "unknown",
  };
}
