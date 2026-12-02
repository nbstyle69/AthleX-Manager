'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Loader2, AlertCircle, ArrowLeft } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useLanguage } from '@/components/language-provider';
import { destinationHref } from '@/lib/auth/destination';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';

type Audience = 'athlete' | 'box';

const SIGNUP_HREF: Record<Audience, string> = {
  athlete: '/signup',
  box: '/pricing/onboarding',
};

export default function LoginForm({ audience }: { audience: Audience }) {
  const { t } = useLanguage();
  const l = t.funnel.login;
  const params = useSearchParams();
  const [email, setEmail]       = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading]   = useState(false);
  const [error, setError]       = useState<string | null>(null);

  const copy =
    audience === 'box'
      ? { subtitle: l.ownerSubtitle, signupPrompt: l.ownerPrompt, signupCta: l.ownerCta }
      : { subtitle: l.athleteSubtitle, signupPrompt: l.athletePrompt, signupCta: l.athleteCta };
  const signupHref = SIGNUP_HREF[audience];

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const supabase = createClient();
      const { data, error: authError } = await supabase.auth.signInWithPassword({ email, password });
      if (authError) { setError(authError.message); setLoading(false); return; }
      if (!data.session) { setError(l.sessionMissing); setLoading(false); return; }

      const res = await fetch('/api/auth/set-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          access_token: data.session.access_token,
          refresh_token: data.session.refresh_token,
        }),
      });
      const json = await res.json();
      if (!json.ok) { setError(l.serverError + json.error); setLoading(false); return; }

      // La destination est calculée par le serveur, `next` compris : la route
      // le filtre, puis demande à la base (get_my_destination).
      window.location.href = destinationHref(params.get('next'));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t.funnel.common.networkError);
      setLoading(false);
    }
  }

  return (
    <div className="w-full max-w-sm mx-auto px-4">
      <Link
        href="/login"
        className="inline-flex items-center gap-2 text-sm text-ax-text-secondary hover:text-ax-text transition-colors mb-6"
      >
        <ArrowLeft size={16} />
        {l.switchProfile}
      </Link>
      <div className="flex flex-col items-center mb-10 gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.png" alt="AthleX" width={96} height={96} className="w-24 h-24 object-contain" />
        <div className="text-center">
          <p className="text-sm text-ax-text-secondary font-medium">{copy.subtitle}</p>
        </div>
      </div>

      <div className="bg-ax-surface rounded-ax-card border border-ax-border p-8">
        <h2 className="text-lg font-bold text-ax-text mb-6">{l.title}</h2>

        {error && (
          <div className="flex items-center gap-2 bg-ax-danger-soft border border-ax-danger rounded-ax-control px-4 py-3 mb-5">
            <AlertCircle size={15} className="text-ax-danger shrink-0" />
            <p className="text-sm text-ax-danger">{error}</p>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-ax-text-secondary mb-1.5 uppercase tracking-wider">{t.funnel.common.email}</label>
            <Input type="email" required value={email} onChange={e => setEmail(e.target.value)}
              placeholder={audience === 'box' ? t.funnel.common.ownerEmailPlaceholder : t.funnel.common.emailPlaceholder}
               />
          </div>
          <div>
            <label className="block text-xs font-semibold text-ax-text-secondary mb-1.5 uppercase tracking-wider">{t.funnel.common.password}</label>
            <Input type="password" required value={password} onChange={e => setPassword(e.target.value)}
              placeholder="••••••••"
               />
          </div>
          <Button type="submit" disabled={loading} variant="ax-white" className="w-full mt-2">
            {loading && <Loader2 size={16} className="animate-spin" />}
            {loading ? l.submitting : l.submit}
          </Button>
        </form>

        <p className="text-sm text-ax-text-secondary text-center mt-5">
          <Link href="/reset-password" className="text-ax-text-secondary hover:text-ax-text hover:underline">
            {l.forgot}
          </Link>
        </p>

        <p className="text-sm text-ax-text-secondary text-center mt-4">
          {copy.signupPrompt}{' '}
          <a href={signupHref} className="text-ax-text font-semibold hover:underline">
            {copy.signupCta}
          </a>
        </p>
      </div>
    </div>
  );
}
