'use client';

/**
 * "What happens next?" picker — the one menu for adding a step, used by
 * the diagram's toolbar, the "+" next to an open branch, and the list.
 */

import { Fragment, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useFlowEditor } from './flow-editor-state';
import {
  NodeIconChip,
  groupNodeTypesByCategory,
  type NodeType,
} from './shared';

const STEP_TYPES: NodeType[] = [
  'start',
  'send_message',
  'send_buttons',
  'send_list',
  'send_media',
  'send_template',
  'send_cta_url',
  'send_form',
  'send_catalog',
  'collect_input',
  'condition',
  'collect_utm',
  'delay',
  'set_tag',
  'update_contact',
  'assign',
  'chat_status',
  'subscription',
  'webhook',
  'google_sheet',
  'start_flow',
  'ai_handover',
  'handoff',
  'end',
];

export function AddStepMenu({
  onPick,
  allowStart = true,
  side = 'bottom',
  className,
  ariaLabel,
  children,
}: {
  onPick: (type: NodeType) => void;
  /** Off when adding after another step — nothing can lead into Start. */
  allowStart?: boolean;
  side?: 'bottom' | 'right';
  className?: string;
  ariaLabel: string;
  children: ReactNode;
}) {
  const t = useTranslations('Flows.builder');
  const { state } = useFlowEditor();
  // A flow has one beginning, so Start is only offered when it's missing.
  const showStart =
    allowStart && !state.nodes.some((n) => n.node_type === 'start');
  const types = STEP_TYPES.filter((type) => type !== 'start' || showStart);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={className} aria-label={ariaLabel}>
        {children}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side={side}
        className="border-border bg-popover max-h-[min(var(--available-height),26rem)] w-[290px] overflow-y-auto p-1.5"
      >
        {groupNodeTypesByCategory(types).map((group, i) => (
          // DropdownMenuGroup (base-ui Menu.Group) is REQUIRED: the
          // DropdownMenuLabel below is base-ui's Menu.GroupLabel, which
          // throws at render without a Menu.Group ancestor (issue #336).
          <Fragment key={group.id}>
            {i > 0 && <DropdownMenuSeparator />}
            <DropdownMenuGroup>
              <DropdownMenuLabel className="text-muted-foreground px-2 py-1.5 text-xs font-medium">
                {t(`categories.${group.id}`)}
              </DropdownMenuLabel>
              {group.types.map((type) => (
                <DropdownMenuItem
                  key={type}
                  onClick={() => onPick(type)}
                  className="gap-3 py-2"
                >
                  <NodeIconChip
                    type={type}
                    size={28}
                    iconSize={16}
                    className="rounded-md"
                  />
                  <span className="flex flex-col">
                    <span className="text-popover-foreground text-[13px] font-semibold">
                      {t(`nodes.${type}.label`)}
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {t(`nodes.${type}.blurb`)}
                    </span>
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
