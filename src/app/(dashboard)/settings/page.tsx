'use client';

import { Suspense, useEffect, useMemo, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { useAuth } from '@/hooks/use-auth';
import { useTheme } from '@/hooks/use-theme';
import { SettingsRail } from '@/components/settings/settings-rail';
import { SettingsOverview } from '@/components/settings/settings-overview';
import { ProfileForm } from '@/components/settings/profile-form';
import { SecurityPanel } from '@/components/settings/security-panel';
import { AppearancePanel } from '@/components/settings/appearance-panel';
import { useCalling } from '@/components/calls/call-provider';
import { CallingSettings } from '@/components/settings/calling-settings';
import { WhatsAppConfig } from '@/components/settings/whatsapp-config';
import { SocialChannelsSettings } from '@/components/settings/social-channels-settings';
import { TemplateManager } from '@/components/settings/template-manager';
import { QuickRepliesManager } from '@/components/settings/quick-replies-manager';
import { FieldsAndTagsPanel } from '@/components/settings/fields-and-tags-panel';
import { DealsSettings } from '@/components/settings/deals-settings';
import { MembersTab } from '@/components/settings/members-tab';
import { ApiKeysSettings } from '@/components/settings/api-keys-settings';
import { WebhooksSettings } from '@/components/settings/webhooks-settings';
import { CatalogProductsSettings } from '@/components/settings/catalog-products-settings';
import { GoogleSheetsSettings } from '@/components/settings/google-sheets-settings';
import { ShopifySettings } from '@/components/settings/shopify-settings';
import { WalletSettings } from '@/components/settings/wallet-settings';
import {
  resolveSection,
  type SettingsSection,
} from '@/components/settings/settings-sections';
import { PageHeader } from '@/components/ui/page-header';

// `useSearchParams` opts this page out of static prerendering unless it
// sits under a Suspense boundary. Without one, the production build hits
// the "missing Suspense with CSR bailout" error and the whole page bails
// to client-side rendering — shipping a settings screen whose rail never
// wires up its click handlers. You land on the section the URL carried
// (the account-menu Settings link points at `?tab=whatsapp`) and can't
// navigate away. Mirror the login/signup split: a thin wrapper supplies
// the boundary; the inner component reads the query string.
export default function SettingsPage() {
  return (
    <Suspense fallback={null}>
      <SettingsPageInner />
    </Suspense>
  );
}

function SettingsPageInner() {
  const searchParams = useSearchParams();
  const { defaultCurrency } = useAuth();
  const { mode } = useTheme();
  const t = useTranslations('Settings');

  // The URL (`?tab=`) is the single source of truth for the active
  // section — deep-linkable, and it keeps the existing links in the
  // app sidebar/header working. Legacy tab values (tags, custom-fields)
  // resolve onto their new home; unknown/empty → the Overview landing.
  const requested = resolveSection(searchParams.get('tab'));

  // Calling only exists for numbers that aren't in coexistence mode.
  const { available: callingAvailable, refresh: refreshCalling } = useCalling();
  const section = requested === 'calling' && !callingAvailable ? 'overview' : requested;

  // Re-check with Meta on opening Settings, then re-read when moving
  // between sections, since the number may just have been connected.
  useEffect(() => {
    void refreshCalling(true);
  }, [refreshCalling]);
  useEffect(() => {
    void refreshCalling();
  }, [requested, refreshCalling]);

  const go = (next: SettingsSection) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set('tab', next);
    // Not router.replace(): that asks the server for the page again and
    // holds the old section on screen until it answers. Every section is
    // already in the browser; useSearchParams picks this change up.
    window.history.replaceState(null, '', `/settings?${params.toString()}`);
  };

  // Cheap, fetch-free rail hints. The Overview landing carries the
  // full live status/counts; the rail just surfaces the two that are
  // already in context.
  const hints: Partial<Record<SettingsSection, ReactNode>> = useMemo(
    () => ({
      appearance: mode.charAt(0).toUpperCase() + mode.slice(1),
      deals: defaultCurrency,
    }),
    [mode, defaultCurrency],
  );

  const panel: Record<SettingsSection, ReactNode> = {
    overview: <SettingsOverview onSelect={go} />,
    profile: <ProfileForm />,
    security: <SecurityPanel />,
    appearance: <AppearancePanel />,
    whatsapp: <WhatsAppConfig />,
    calling: <CallingSettings />,
    social: <SocialChannelsSettings />,
    templates: <TemplateManager />,
    'quick-replies': <QuickRepliesManager />,
    fields: <FieldsAndTagsPanel />,
    deals: <DealsSettings />,
    wallet: <WalletSettings />,
    members: <MembersTab />,
    api: <ApiKeysSettings />,
    webhooks: <WebhooksSettings />,
    products: <CatalogProductsSettings />,
    google: <GoogleSheetsSettings />,
    shopify: <ShopifySettings />,
  };

  return (
    <div>
      <PageHeader
        title={t('pageTitle')}
        description={t('pageDesc')}
      />

      <div className="mt-6 grid gap-6 lg:grid-cols-[236px_minmax(0,1fr)] lg:items-start">
        <SettingsRail
          active={section}
          onSelect={go}
          hints={hints}
          hidden={callingAvailable ? undefined : ['calling']}
        />
        <div className="min-w-0">{panel[section]}</div>
      </div>
    </div>
  );
}
