/**
 * MCP Prompts — predefined workflows that teach the AI
 * how to use DroidPilot tools effectively.
 *
 * These are the "playbooks" that turn a generic AI into
 * a competent Android tester.
 */

interface PromptMessage {
  role: "user";
  content: { type: "text"; text: string };
}

interface PromptDef {
  name: string;
  description: string;
  arguments: { name: string; description: string; required: boolean }[];
  getMessages: (args: Record<string, string>) => PromptMessage[];
}

export const PROMPTS: Record<string, PromptDef> = {
  test_app: {
    name: "test_app",
    description:
      "Comprehensive app testing workflow. The AI explores the app, understands its structure, then systematically tests each screen and flow.",
    arguments: [
      {
        name: "package_name",
        description:
          "App package name (e.g. com.example.app). If omitted, tests the currently open app.",
        required: false,
      },
      {
        name: "focus_area",
        description:
          "Specific area to focus on (e.g. 'login flow', 'settings', 'checkout'). If omitted, tests everything.",
        required: false,
      },
    ],
    getMessages: (args) => {
      const pkg = args.package_name
        ? "the app \"" + args.package_name + "\""
        : "the currently open app";
      const focus = args.focus_area
        ? "Focus especially on: " + args.focus_area + "\n\n"
        : "";
      return [
        {
          role: "user",
          content: {
            type: "text",
            text:
              "Test " +
              pkg +
              " on the connected Android device.\n\n" +
              focus +
              "Follow this workflow:\n\n" +
              "## Phase 1: Understand\n" +
              "1. Call list_devices to confirm a device is connected\n" +
              "2. Call device_info to understand the device\n" +
              "3. Call get_app_map to check if we already know this app\n" +
              "4. If no app map exists, call explore_app to auto-discover screens (max_screens: 8, max_depth: 3)\n" +
              "5. Call get_app_map to review what was discovered\n\n" +
              "## Phase 2: Plan\n" +
              "Based on the app map, identify:\n" +
              "- All user-facing screens\n" +
              "- Critical user flows (login, main feature, settings, etc.)\n" +
              "- Input fields that need testing\n" +
              "- Navigation paths between screens\n\n" +
              "## Phase 3: Test Each Screen\n" +
              "For each screen in the app map:\n" +
              "1. Navigate to the screen\n" +
              "2. Call get_ui_tree to see all elements\n" +
              "3. Call screenshot to visually inspect the layout\n" +
              "4. Test every interactive element:\n" +
              "   - Tap buttons and verify the response (action verification will show what changed)\n" +
              "   - Type in text fields (test normal text, empty, and edge cases)\n" +
              "   - Test scroll behavior if the screen scrolls\n" +
              "5. Press BACK and verify correct navigation\n" +
              "6. Note any issues: crashes, broken layouts, unresponsive buttons, missing text\n\n" +
              "## Phase 4: Test Flows\n" +
              "For each identified flow:\n" +
              "1. Start from the beginning of the flow\n" +
              "2. Complete each step, verifying state changes\n" +
              "3. Test the happy path first\n" +
              "4. Then test error cases (wrong input, empty fields, etc.)\n\n" +
              "## Phase 5: Edge Cases\n" +
              "- Rotate the device (if possible)\n" +
              "- Press HOME and return to the app\n" +
              "- Test with keyboard visible/hidden\n" +
              "- Check for any blocking dialogs using diagnose\n\n" +
              "## Phase 6: Report\n" +
              "Summarize findings:\n" +
              "- Screens tested and their status\n" +
              "- Flows tested and their status\n" +
              "- Bugs found (with steps to reproduce)\n" +
              "- UI/UX issues\n" +
              "- Suggestions for improvement\n\n" +
              "IMPORTANT RULES:\n" +
              "- After EVERY tap/swipe/type action, read the verification result to understand what happened\n" +
              "- If something unexpected happens, call diagnose before continuing\n" +
              "- If you get lost, call screenshot + get_ui_tree to reorient\n" +
              "- Use wait_for after actions that trigger loading\n" +
              "- Use tap_element with text matching instead of raw coordinates when possible\n" +
              "- Call add_app_note to save any important behavioral observations",
          },
        },
      ];
    },
  },

  explore_and_learn: {
    name: "explore_and_learn",
    description:
      "Explore an app and build a comprehensive knowledge map. The AI systematically visits every screen, labels them, and documents navigation paths.",
    arguments: [
      {
        name: "package_name",
        description:
          "App package name. If omitted, explores the current app.",
        required: false,
      },
    ],
    getMessages: (args) => {
      const pkg = args.package_name
        ? 'Launch "' + args.package_name + '" first, then explore it.'
        : "Explore the currently open app.";
      return [
        {
          role: "user",
          content: {
            type: "text",
            text:
              pkg +
              "\n\n## Workflow:\n\n" +
              "1. Call list_devices to confirm device is connected\n" +
              "2. Call screenshot to see the current state\n" +
              "3. Call explore_app with max_screens=15 to auto-discover screens\n" +
              "4. Call get_app_map to see what was found\n\n" +
              "Now manually improve the map:\n" +
              "5. For each discovered screen:\n" +
              "   a. Navigate to it\n" +
              "   b. Call screenshot to see it visually\n" +
              "   c. Call learn_screen with a clear human-friendly label and description\n" +
              "   d. For important interactive elements, call teach_element to document what they do\n\n" +
              "6. Identify the main user flows and call teach_flow for each:\n" +
              "   - Login/signup flow\n" +
              "   - Main feature flow (whatever the app's core purpose is)\n" +
              "   - Settings/profile flow\n" +
              "   - Any other important journeys\n\n" +
              "7. Call add_app_note for anything notable:\n" +
              '   - "First launch shows onboarding carousel"\n' +
              '   - "Requires login before accessing main features"\n' +
              '   - "Pull-to-refresh on the feed screen"\n\n' +
              "8. Call get_app_map to show the final comprehensive map\n\n" +
              "The goal is to build knowledge so thorough that any AI agent can pick up this app map in a future session and immediately know how to navigate and test the app.",
          },
        },
      ];
    },
  },

  quick_check: {
    name: "quick_check",
    description:
      "Quick smoke test — take a screenshot, check for obvious issues, verify the app is responsive.",
    arguments: [],
    getMessages: () => [
      {
        role: "user",
        content: {
          type: "text",
          text:
            "Do a quick health check on the Android device and the currently open app.\n\n" +
            "1. Call diagnose to check device state\n" +
            "2. Call screenshot to see the current screen\n" +
            "3. Call get_ui_tree to verify UI is responsive\n" +
            "4. Call current_app to identify the foreground app\n" +
            "5. Try tapping a few interactive elements and verify they respond\n" +
            "6. Press BACK and verify navigation works\n" +
            "7. Press HOME and verify the launcher appears\n\n" +
            "Report:\n" +
            "- Device status (any issues?)\n" +
            "- App status (responsive? any visible bugs?)\n" +
            "- Screenshot observations (layout ok? text readable? elements aligned?)",
        },
      },
    ],
  },

  test_flow: {
    name: "test_flow",
    description:
      "Test a specific user flow that was previously defined with teach_flow, or describe a flow to test ad-hoc.",
    arguments: [
      {
        name: "flow_name",
        description:
          "Name of a saved flow (from teach_flow), or a natural language description like 'login with email and password'",
        required: true,
      },
    ],
    getMessages: (args) => [
      {
        role: "user",
        content: {
          type: "text",
          text:
            'Test this flow on the Android device: "' +
            args.flow_name +
            '"\n\n' +
            "## Workflow:\n\n" +
            "1. Call get_app_map to check if this flow is saved\n" +
            "2. If saved, follow the defined steps exactly\n" +
            "3. If not saved, interpret the flow description and figure out the steps\n\n" +
            "For each step in the flow:\n" +
            "a. Call get_ui_tree to see available elements\n" +
            "b. Perform the action (tap, type, scroll, etc.)\n" +
            "c. Read the action verification to confirm it worked\n" +
            "d. If something unexpected happens, call screenshot and diagnose\n" +
            "e. Use wait_for if the step triggers loading\n\n" +
            "After completing the flow:\n" +
            "- Report whether each step succeeded or failed\n" +
            "- Note any unexpected behavior\n" +
            "- If the flow was ad-hoc and worked, ask if I want to save it with teach_flow\n\n" +
            "IMPORTANT: Use tap_element with text matching, not raw coordinates. This makes the test resilient to layout changes.",
        },
      },
    ],
  },

  accessibility_audit: {
    name: "accessibility_audit",
    description:
      "Check the current screen for accessibility issues: missing content descriptions, small tap targets, poor contrast hints.",
    arguments: [],
    getMessages: () => [
      {
        role: "user",
        content: {
          type: "text",
          text:
            "Run an accessibility audit on the current screen.\n\n" +
            "1. Call get_ui_tree to get all elements\n" +
            "2. Call screenshot to visually inspect\n\n" +
            "Check for these issues:\n\n" +
            "**Missing Content Descriptions:**\n" +
            "- Find all clickable/interactive elements that have empty text AND empty contentDesc\n" +
            "- These are invisible to screen readers\n\n" +
            "**Small Tap Targets:**\n" +
            "- Check bounds of clickable elements\n" +
            "- Flag any with width or height < 48dp (about 144px on xxhdpi)\n" +
            "- Android minimum recommended touch target is 48x48dp\n\n" +
            "**Element Labeling:**\n" +
            "- Are text fields labeled? (check for associated labels or hints)\n" +
            "- Are images/icons described?\n\n" +
            "**Structure:**\n" +
            "- Is there a logical reading order?\n" +
            "- Are related elements grouped?\n\n" +
            "Report all issues found with:\n" +
            "- Element description (what it is)\n" +
            "- Issue type\n" +
            "- Severity (critical/major/minor)\n" +
            "- Suggested fix",
        },
      },
    ],
  },
};

export type PromptName = keyof typeof PROMPTS;
