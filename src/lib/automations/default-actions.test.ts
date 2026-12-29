import { describe, expect, it } from 'vitest'
import { chooseReply, parseDefaultActions, type ChannelActions } from './default-actions'

const HOURS = { mon: [['09:00', '18:00']] }
const base = { timezone: 'Asia/Kolkata', working_hours: HOURS, actions: {} }
const wa = (actions: object, extra: object = {}) =>
  parseDefaultActions({ ...base, actions: { whatsapp: actions }, ...extra })

describe('parseDefaultActions', () => {
  it('accepts empty settings', () => {
    expect(parseDefaultActions(base)).toEqual({ ok: true, value: base })
  })
  it.each([null, undefined, 'x', [], {}])('rejects a malformed body: %j', (body) => {
    expect(parseDefaultActions(body).ok).toBe(false)
  })
  it('rejects bad working hours', () => {
    expect(wa({}, { working_hours: { mon: [['18:00', '09:00']] } }).ok).toBe(false)
  })
  it('needs a reply for a switched-on action, not for a switched-off one', () => {
    expect(wa({ welcome: { enabled: true } }).ok).toBe(false)
    expect(wa({ welcome: { enabled: false } }).ok).toBe(true)
  })
  it('needs working hours for the off-hours reply', () => {
    const off = { off_hours: { enabled: true, material_id: 'm' } }
    expect(wa(off).ok).toBe(true)
    expect(wa(off, { working_hours: null }).ok).toBe(false)
  })
  it.each([0, -1, 1.5, 1381, 'abc'])('rejects a waiting time of %j', (minutes) => {
    expect(wa({ waiting: { enabled: true, material_id: 'm', minutes } }).ok).toBe(false)
  })
  it('needs a team when routing is on', () => {
    expect(wa({ route_new: { enabled: true } }).ok).toBe(false)
    expect(wa({ route_new: { enabled: true, team_id: 't' } }).ok).toBe(true)
  })
  it('keeps the assignee unless told otherwise', () => {
    const r = wa({ reopen: { enabled: true } })
    expect(r.ok && r.value.actions.whatsapp?.reopen).toEqual({ enabled: true, keep_assignee: true })
  })
  it('drops unknown channels, actions and fields', () => {
    const r = parseDefaultActions({
      ...base,
      actions: { tiktok: { welcome: {} }, whatsapp: { evil: {}, welcome: { enabled: false, x: 1 } } },
    })
    expect(r.ok && r.value.actions).toEqual({ whatsapp: { welcome: { enabled: false } } })
  })
})

describe('chooseReply', () => {
  const on = { enabled: true, material_id: 'm' }
  const all: ChannelActions = { off_hours: on, no_agent_online: on, welcome: on, fallback: on }
  const s = { open: true, agentOnline: true, firstMessage: false, answered: false, assigned: false }

  it('goes from most to least specific', () => {
    expect(chooseReply(all, { ...s, open: false, agentOnline: false, firstMessage: true })).toBe('off_hours')
    expect(chooseReply(all, { ...s, agentOnline: false, firstMessage: true })).toBe('no_agent_online')
    expect(chooseReply(all, { ...s, firstMessage: true })).toBe('welcome')
    expect(chooseReply(all, s)).toBe('fallback')
  })
  it('stays silent when a bot already answered', () => {
    expect(chooseReply(all, { ...s, open: false, answered: true })).toBeNull()
  })
  it('sends the off-hours reply anyway when "always" is on, but only off hours', () => {
    const always = { ...all, off_hours: { ...on, always: true } }
    expect(chooseReply(always, { ...s, open: false, answered: true })).toBe('off_hours')
    expect(chooseReply(always, { ...s, open: true, answered: true })).toBeNull()
  })
  it('does not send the fallback into a chat an agent owns', () => {
    expect(chooseReply(all, { ...s, assigned: true })).toBeNull()
  })
  it('treats unset working hours as open for "no agent online" and never as off hours', () => {
    expect(chooseReply(all, { ...s, open: null, agentOnline: false })).toBe('no_agent_online')
    expect(chooseReply({ off_hours: on }, { ...s, open: null })).toBeNull()
  })
  it('does not promise an agent outside working hours', () => {
    expect(chooseReply({ no_agent_online: on }, { ...s, open: false, agentOnline: false })).toBeNull()
  })
  it('does nothing when everything is off', () => {
    expect(chooseReply({}, { ...s, firstMessage: true, agentOnline: false })).toBeNull()
  })
})
