/**
 * Multi-strategy element finder with auto-scroll support.
 * Finds elements by text, ID, class, spatial proximity, or combinations.
 */

import * as adb from "./adb.js";

export interface ElementQuery {
  text?: string;
  resourceId?: string;
  className?: string;
  nearText?: string;
  index?: number;
  exact?: boolean;
  scrollToFind?: boolean;
}

export interface FoundElement {
  node: adb.UiNode;
  x: number;
  y: number;
  description: string;
  matchStrategy: string;
}

function nodeCenter(node: adb.UiNode): { x: number; y: number } {
  return {
    x: Math.round((node.bounds.x1 + node.bounds.x2) / 2),
    y: Math.round((node.bounds.y1 + node.bounds.y2) / 2),
  };
}

function nodeLabel(node: adb.UiNode): string {
  return node.text || node.contentDesc || node.resourceId || node.className;
}

function matchesText(node: adb.UiNode, text: string, exact: boolean): boolean {
  const lower = text.toLowerCase();
  const nodeText = (node.text || "").toLowerCase();
  const desc = (node.contentDesc || "").toLowerCase();

  if (exact) {
    return nodeText === lower || desc === lower;
  }
  return nodeText.includes(lower) || desc.includes(lower);
}

function matchesResourceId(node: adb.UiNode, id: string): boolean {
  if (!node.resourceId) return false;
  return node.resourceId === id || node.resourceId.endsWith(`:id/${id}`) || node.resourceId.includes(id);
}

function matchesClassName(node: adb.UiNode, className: string): boolean {
  const lower = className.toLowerCase();
  return node.className.toLowerCase().includes(lower);
}

function distance(n1: adb.UiNode, n2: adb.UiNode): number {
  const c1 = nodeCenter(n1);
  const c2 = nodeCenter(n2);
  return Math.sqrt((c1.x - c2.x) ** 2 + (c1.y - c2.y) ** 2);
}

/**
 * Find elements matching a composite query.
 * Applies filters in order: text → resourceId → className → nearText proximity.
 */
export function findElements(
  nodes: adb.UiNode[],
  query: ElementQuery
): FoundElement[] {
  let candidates = [...nodes];
  let strategy = "";

  // Filter by text
  if (query.text) {
    candidates = candidates.filter((n) => matchesText(n, query.text!, query.exact ?? false));
    strategy = `text="${query.text}"`;
  }

  // Filter by resource ID
  if (query.resourceId) {
    candidates = candidates.filter((n) => matchesResourceId(n, query.resourceId!));
    strategy += (strategy ? " + " : "") + `id="${query.resourceId}"`;
  }

  // Filter by class name
  if (query.className) {
    candidates = candidates.filter((n) => matchesClassName(n, query.className!));
    strategy += (strategy ? " + " : "") + `class="${query.className}"`;
  }

  // Sort by proximity to another element
  if (query.nearText && candidates.length > 1) {
    const anchor = nodes.find((n) => matchesText(n, query.nearText!, false));
    if (anchor) {
      candidates.sort((a, b) => distance(a, anchor) - distance(b, anchor));
      strategy += (strategy ? " + " : "") + `near="${query.nearText}"`;
    }
  }

  // Apply index
  if (query.index !== undefined && query.index >= 0) {
    candidates = candidates[query.index] ? [candidates[query.index]!] : [];
    strategy += ` [index=${query.index}]`;
  }

  return candidates.map((node) => {
    const center = nodeCenter(node);
    return {
      node,
      x: center.x,
      y: center.y,
      description: `${nodeLabel(node)} [${node.className.split(".").pop()}] at (${center.x},${center.y})`,
      matchStrategy: strategy,
    };
  });
}

/**
 * Find a single element, optionally scrolling to locate it.
 */
export async function findElement(
  serial: string | null,
  query: ElementQuery,
  maxScrollAttempts = 5
): Promise<{ element: FoundElement | null; scrolled: boolean }> {
  // First check current screen
  let xml = await adb.dumpUiHierarchy(serial);
  let nodes = adb.parseUiHierarchy(xml);
  let results = findElements(nodes, query);

  if (results.length > 0) {
    return { element: results[0]!, scrolled: false };
  }

  if (!query.scrollToFind) {
    return { element: null, scrolled: false };
  }

  // Auto-scroll to find: detect scrollable containers and scroll down
  for (let attempt = 0; attempt < maxScrollAttempts; attempt++) {
    await adb.scroll(serial, "down", 0.4);
    await new Promise((r) => setTimeout(r, 500));

    xml = await adb.dumpUiHierarchy(serial);
    nodes = adb.parseUiHierarchy(xml);
    results = findElements(nodes, query);

    if (results.length > 0) {
      return { element: results[0]!, scrolled: true };
    }
  }

  // Scroll back up and try scrolling up from original position
  for (let attempt = 0; attempt < maxScrollAttempts; attempt++) {
    await adb.scroll(serial, "up", 0.4);
  }

  // Try scrolling up
  for (let attempt = 0; attempt < Math.floor(maxScrollAttempts / 2); attempt++) {
    await adb.scroll(serial, "up", 0.4);
    await new Promise((r) => setTimeout(r, 500));

    xml = await adb.dumpUiHierarchy(serial);
    nodes = adb.parseUiHierarchy(xml);
    results = findElements(nodes, query);

    if (results.length > 0) {
      return { element: results[0]!, scrolled: true };
    }
  }

  return { element: null, scrolled: true };
}
