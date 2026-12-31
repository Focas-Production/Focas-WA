import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import ko from "../../../messages/ko.json";
import { findNavItem, NAV_GROUPS, SETTINGS_ITEM } from "./nav";

describe("findNavItem", () => {
  it("finds the item a nested page belongs to", () => {
    expect(findNavItem("/comment-automations/new")?.item.labelKey).toBe("commentAutomations");
    expect(findNavItem("/whatsapp-flows/abc")?.item.labelKey).toBe("whatsappFlows");
    expect(findNavItem("/flows/abc/runs")?.item.labelKey).toBe("flows");
    expect(findNavItem("/settings")?.item.labelKey).toBe("settings");
  });

  it("does not match on a shared prefix or an unknown page", () => {
    expect(findNavItem("/flowsheet")).toBeNull();
    expect(findNavItem("/nope")).toBeNull();
  });
});

it("has a label for every item and section in both languages", () => {
  for (const { Sidebar } of [en, ko] as { Sidebar: Record<string, unknown> & { sections: Record<string, string> } }[]) {
    for (const { section, items } of NAV_GROUPS) {
      if (section) expect(Sidebar.sections[section]).toBeTruthy();
      for (const { labelKey } of [...items, SETTINGS_ITEM]) expect(Sidebar[labelKey]).toBeTruthy();
    }
  }
});
