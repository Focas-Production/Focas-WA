import type { AutomationTriggerType } from '@/types'
import { validateInteractivePayload } from '@/lib/whatsapp/interactive'
import { catalogProblems } from '@/lib/whatsapp/catalog'
import { isValidTimeZone } from '@/lib/automations/time-of-day'
import { KEYWORD_MATCH_TYPES } from '@/lib/automations/keyword-match'
import { nextRun, parseSchedule } from '@/lib/automations/schedule'

// ------------------------------------------------------------
// Pre-flight config validation for automations about to be activated.
//
// Activating a broken automation (e.g. an add_tag step with tag_id="")
// used to succeed silently — every trigger then produced a failed log
// row with a cryptic "add_tag needs contact + tag_id" message, and
// users often didn't notice until reviewing logs. This module lets
// the API refuse activation with a useful 400 response instead.
//
// The rules here mirror the runtime checks in engine.ts's runStep;
// they're the same invariants, enforced one step earlier so failures
// surface at save time.
// ------------------------------------------------------------

export interface ValidationIssue {
  /** Dot-path for the UI to highlight; stable enough to build a table. */
  path: string
  message: string
}

interface StepLike {
  step_type: string
  step_config: Record<string, unknown>
  branches?: { yes?: StepLike[]; no?: StepLike[] }
}

export function validateStepsForActivation(steps: StepLike[]): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  if (!Array.isArray(steps) || steps.length === 0) {
    issues.push({
      path: 'steps',
      message: 'active automations need at least one step',
    })
    return issues
  }
  walk(steps, '', issues)
  return issues
}

function walk(steps: StepLike[], prefix: string, issues: ValidationIssue[]): void {
  steps.forEach((s, i) => {
    const path = `${prefix}steps[${i}]`
    validateOne(s, path, issues)
    if (s.step_type === 'condition' && s.branches) {
      if (s.branches.yes) walk(s.branches.yes, `${path}.yes.`, issues)
      if (s.branches.no) walk(s.branches.no, `${path}.no.`, issues)
    }
  })
}

function validateOne(step: StepLike, path: string, issues: ValidationIssue[]): void {
  const c = step.step_config ?? {}
  switch (step.step_type) {
    case 'send_message':
      if (!nonEmpty(c.text)) {
        issues.push({ path: `${path}.text`, message: 'message text is required' })
      }
      break
    case 'send_buttons':
    case 'send_list': {
      // The whole step_config IS the interactive payload; validate it
      // against Meta's limits (same check the engine runs before send).
      const result = validateInteractivePayload(c)
      if (!result.ok) {
        issues.push({ path: `${path}.interactive`, message: result.error })
      }
      break
    }
    case 'send_template':
      if (!nonEmpty(c.template_name)) {
        issues.push({ path: `${path}.template_name`, message: 'template name is required' })
      }
      for (const [key, value] of Object.entries((c.variables ?? {}) as Record<string, unknown>)) {
        if (!nonEmpty(value)) {
          issues.push({
            path: `${path}.variables.${key}`,
            message: `fill in the template value {{${key}}}`,
          })
        }
      }
      break
    case 'send_catalog':
      for (const p of catalogProblems(c)) {
        issues.push({ path: `${path}.${p.field}`, message: p.message })
      }
      break
    case 'send_material':
      if (!nonEmpty(c.material_id)) {
        issues.push({ path: `${path}.material_id`, message: 'choose a reply material' })
      }
      break
    case 'start_flow':
      if (!nonEmpty(c.flow_id)) {
        issues.push({ path: `${path}.flow_id`, message: 'choose a chatbot' })
      }
      break
    case 'start_sequence':
      if (!nonEmpty(c.sequence_id)) {
        issues.push({ path: `${path}.sequence_id`, message: 'choose a sequence' })
      }
      break
    case 'stop_sequence':
      // No sequence chosen means all of them.
      break
    case 'start_ai':
      // No config required.
      break
    case 'add_tag':
    case 'remove_tag':
      if (!nonEmpty(c.tag_id)) {
        issues.push({ path: `${path}.tag_id`, message: 'tag is required' })
      }
      break
    case 'assign_conversation':
      if (c.mode === 'specific' && !nonEmpty(c.agent_id)) {
        issues.push({
          path: `${path}.agent_id`,
          message: 'agent is required when mode is "specific"',
        })
      }
      if (c.mode === 'team' && !nonEmpty(c.team_id)) {
        issues.push({ path: `${path}.team_id`, message: 'choose a team' })
      }
      break
    case 'update_contact_field':
      if (!nonEmpty(c.field)) {
        issues.push({ path: `${path}.field`, message: 'field name is required' })
      }
      if (c.value === undefined || c.value === null || c.value === '') {
        issues.push({ path: `${path}.value`, message: 'field value is required' })
      }
      break
    case 'create_deal':
      if (!nonEmpty(c.pipeline_id)) {
        issues.push({ path: `${path}.pipeline_id`, message: 'pipeline is required' })
      }
      if (!nonEmpty(c.stage_id)) {
        issues.push({ path: `${path}.stage_id`, message: 'stage is required' })
      }
      if (!nonEmpty(c.title)) {
        issues.push({ path: `${path}.title`, message: 'title is required' })
      }
      break
    case 'wait':
      if (typeof c.amount !== 'number' || !Number.isFinite(c.amount) || c.amount <= 0) {
        issues.push({ path: `${path}.amount`, message: 'wait amount must be greater than 0' })
      }
      if (!['minutes', 'hours', 'days'].includes(String(c.unit))) {
        issues.push({
          path: `${path}.unit`,
          message: 'wait unit must be minutes, hours, or days',
        })
      }
      break
    case 'condition':
      validateCondition(c, path, issues)
      break
    case 'send_webhook':
      if (!nonEmpty(c.url)) {
        issues.push({ path: `${path}.url`, message: 'webhook URL is required' })
        break
      }
      try {
        const u = new URL(String(c.url))
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
          issues.push({
            path: `${path}.url`,
            message: 'webhook URL must use http or https',
          })
        }
      } catch {
        issues.push({ path: `${path}.url`, message: 'webhook URL is not a valid URL' })
      }
      break
    case 'close_conversation':
      // No config required.
      break
    default:
      issues.push({ path, message: `unknown step type: ${step.step_type}` })
  }
}

/** Shared by condition steps and the trigger's "continue only if" block. */
function validateCondition(
  c: Record<string, unknown>,
  path: string,
  issues: ValidationIssue[],
): void {
  if (!nonEmpty(c.subject)) {
    issues.push({ path: `${path}.subject`, message: 'condition subject is required' })
    // Still report the operand, so one save lists everything missing.
  }
  if (c.subject === 'keyword') {
    issues.push(...validateKeywords(c, path))
    return
  }
  if (c.subject === 'message_content') {
    // An empty value is "contained" in every message.
    if (!nonEmpty(c.value)) {
      issues.push({ path: `${path}.value`, message: 'text to look for is required' })
    }
    return
  }
  if (!nonEmpty(c.operand)) {
    issues.push({ path: `${path}.operand`, message: 'condition operand is required' })
  }
  if (nonEmpty(c.timezone) && !isValidTimeZone(String(c.timezone))) {
    issues.push({ path: `${path}.timezone`, message: 'condition timezone is not a valid timezone' })
  }
}

function validateKeywords(cfg: Record<string, unknown>, path: string): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const k = cfg.keywords
  if (!Array.isArray(k) || k.length === 0) {
    issues.push({ path: `${path}.keywords`, message: 'at least one keyword is required' })
  } else if (k.some((v) => typeof v !== 'string' || v.trim() === '')) {
    issues.push({ path: `${path}.keywords`, message: 'keywords cannot be empty strings' })
  }
  // A missing match_type means "contains" at runtime, so only an explicit
  // unrecognised value is invalid.
  if (
    cfg.match_type != null &&
    !(KEYWORD_MATCH_TYPES as readonly unknown[]).includes(cfg.match_type)
  ) {
    issues.push({
      path: `${path}.match_type`,
      message: 'match type must be "contains", "exact" or "fuzzy"',
    })
  }
  return issues
}

export function validateTriggerForActivation(
  triggerType: AutomationTriggerType | string,
  triggerConfig: unknown,
): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const cfg = (triggerConfig ?? {}) as Record<string, unknown>

  if (triggerType === 'keyword_match') {
    issues.push(...validateKeywords(cfg, 'trigger'))
  } else if (triggerType === 'time_based') {
    if (!nonEmpty(cfg.schedule)) {
      issues.push({ path: 'trigger.schedule', message: 'schedule is required' })
    } else if (!parseSchedule(String(cfg.schedule))) {
      issues.push({
        path: 'trigger.schedule',
        message: 'schedule must be a time (HH:mm) or a cron expression',
      })
    } else if (!nonEmpty(cfg.timezone) || !isValidTimeZone(String(cfg.timezone))) {
      issues.push({ path: 'trigger.timezone', message: 'choose a timezone' })
    } else if (!nextRun(String(cfg.schedule), String(cfg.timezone), new Date())) {
      issues.push({ path: 'trigger.schedule', message: 'this schedule never comes round' })
    }
    // Every action works on a contact, so a schedule needs an audience.
    if (!nonEmpty(cfg.audience_tag_id)) {
      issues.push({ path: 'trigger.audience_tag_id', message: 'choose which contacts to run for' })
    }
  } else if (triggerType === 'tag_added') {
    if (!nonEmpty(cfg.tag_id)) {
      issues.push({ path: 'trigger.tag_id', message: 'tag is required' })
    }
  } else if (triggerType === 'interactive_reply') {
    const ids = cfg.reply_ids
    if (!Array.isArray(ids) || ids.length === 0) {
      issues.push({
        path: 'trigger.reply_ids',
        message: 'at least one reply id is required',
      })
    } else if (ids.some((v) => typeof v !== 'string' || v.trim() === '')) {
      issues.push({
        path: 'trigger.reply_ids',
        message: 'reply ids cannot be empty strings',
      })
    }
  }

  const filters = cfg.filters
  if (filters != null) {
    if (!Array.isArray(filters) || filters.some((g) => !Array.isArray(g))) {
      issues.push({ path: 'trigger.filters', message: 'filters are malformed' })
    } else {
      filters.forEach((group: unknown[], gi) =>
        group.forEach((condition, ci) =>
          validateCondition(
            (condition ?? {}) as Record<string, unknown>,
            `trigger.filters[${gi}][${ci}]`,
            issues,
          ),
        ),
      )
    }
  }

  return issues
}

function nonEmpty(v: unknown): boolean {
  return typeof v === 'string' && v.trim().length > 0
}
