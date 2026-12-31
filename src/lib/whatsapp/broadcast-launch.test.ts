import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';

import { memoryDb } from '@/lib/test/memory-db';
import { resolveAudience } from './broadcast-launch';

describe('campaign CSV', () => {
  it('finds contacts saved with 91 and keeps their opt-out', async () => {
    const mem = memoryDb();
    const contact = (id: string, phone: string, allow_campaign: boolean) => ({
      id,
      account_id: 'a',
      phone,
      phone_normalized: phone,
      allow_campaign,
    });
    mem.tables.contacts = [
      contact('in', '919876543210', true),
      contact('out', '919876543211', false),
    ];
    const { contacts, optedOut } = await resolveAudience(
      mem.client as unknown as SupabaseClient,
      'a',
      'u',
      {
        type: 'csv',
        csvContacts: [
          { phone: '9876543210' },
          { phone: '+91 98765 43210' },
          { phone: '9876543211' },
          { phone: '9876543212', name: 'New' },
        ],
      }
    );
    expect(contacts.map((c) => c.phone)).toEqual([
      '919876543210',
      '919876543212',
    ]);
    expect(optedOut).toBe(1);
    expect(mem.tables.contacts).toHaveLength(3);
  });
});
