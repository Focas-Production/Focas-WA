import {
  Bell,
  Bot,
  ClipboardList,
  GitBranch,
  LayoutDashboard,
  Library,
  ListOrdered,
  MessageCircleReply,
  MessageSquare,
  Phone,
  Radio,
  Settings,
  SlidersHorizontal,
  Split,
  Ticket,
  Users,
  Workflow,
  Zap,
} from "lucide-react";

export interface NavItem {
  href: string;
  /** Key in the `Sidebar` messages. */
  labelKey: string;
  icon: typeof LayoutDashboard;
  /** Shows a small "Beta" chip after the label. Informational only. */
  beta?: boolean;
}

export interface NavGroup {
  /** Key in the `Sidebar.sections` messages; the first group has no label. */
  section?: string;
  items: NavItem[];
}

/** The sidebar, and the source of the header's breadcrumb. */
export const NAV_GROUPS: NavGroup[] = [
  {
    items: [
      { href: "/dashboard", labelKey: "dashboard", icon: LayoutDashboard },
      { href: "/inbox", labelKey: "inbox", icon: MessageSquare },
      { href: "/calls", labelKey: "calls", icon: Phone },
      { href: "/tickets", labelKey: "tickets", icon: Ticket },
      { href: "/notifications", labelKey: "notifications", icon: Bell },
    ],
  },
  {
    section: "customers",
    items: [
      { href: "/contacts", labelKey: "contacts", icon: Users },
      { href: "/pipelines", labelKey: "pipelines", icon: GitBranch },
      { href: "/broadcasts", labelKey: "broadcasts", icon: Radio },
    ],
  },
  {
    section: "automation",
    items: [
      { href: "/automations", labelKey: "automations", icon: Zap },
      { href: "/comment-automations", labelKey: "commentAutomations", icon: MessageCircleReply },
      { href: "/flows", labelKey: "flows", icon: Workflow, beta: true },
      { href: "/whatsapp-flows", labelKey: "whatsappFlows", icon: ClipboardList },
      { href: "/sequences", labelKey: "sequences", icon: ListOrdered },
    ],
  },
  {
    section: "replies",
    items: [
      { href: "/agents", labelKey: "aiAgents", icon: Bot },
      { href: "/reply-materials", labelKey: "replyMaterials", icon: Library },
      { href: "/routing", labelKey: "routing", icon: Split },
      { href: "/default-actions", labelKey: "defaultActions", icon: SlidersHorizontal },
    ],
  },
];

export const SETTINGS_ITEM: NavItem = { href: "/settings", labelKey: "settings", icon: Settings };

export function isNavActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function findNavItem(pathname: string): { item: NavItem; section?: string } | null {
  for (const { section, items } of [...NAV_GROUPS, { items: [SETTINGS_ITEM] } as NavGroup]) {
    const item = items.find((i) => isNavActive(pathname, i.href));
    if (item) return { item, section };
  }
  return null;
}
