'use client';

import { useCallback, useEffect, useState } from 'react';

import { createClient } from '@/lib/supabase/client';
import type { Broadcast } from '@/types';

interface Named {
  id: string;
  name: string;
}

/** Names behind "Sent by": team members and API keys of this account. */
export function useSenders() {
  const [apiKeys, setApiKeys] = useState<Named[]>([]);
  const [members, setMembers] = useState<Named[]>([]);

  useEffect(() => {
    let active = true;
    const supabase = createClient();
    void supabase
      .from('api_keys')
      .select('id, name')
      .order('name')
      .then(({ data }) => {
        if (active && data) setApiKeys(data);
      });
    void supabase
      .from('profiles')
      .select('user_id, full_name, email')
      .then(({ data }) => {
        if (active && data) {
          setMembers(
            data.map((p) => ({ id: p.user_id, name: p.full_name || p.email }))
          );
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const keyName = useCallback(
    (id: string | null | undefined) =>
      apiKeys.find((k) => k.id === id)?.name ?? null,
    [apiKeys]
  );
  /** Null while loading, or when that member has left. */
  const senderOf = useCallback(
    (b: Pick<Broadcast, 'user_id' | 'api_key_id'>) => {
      if (!b.api_key_id) {
        return members.find((m) => m.id === b.user_id)?.name ?? null;
      }
      const name = keyName(b.api_key_id);
      return name && `API: ${name}`;
    },
    [members, keyName]
  );
  return { apiKeys, keyName, senderOf };
}
