'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  Building2, Mail, Lock, ChevronRight, ArrowLeft, Check,
  Eye, EyeOff, AlertCircle, Loader2, ImagePlus, X,
  MapPin, Globe, Phone, Calendar,
} from 'lucide-react';
import { LandingHeader } from '@/components/landing/header';
import { useLanguage } from '@/components/language-provider';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { connexionHref, estEspaceCoach, planDemande, planDuCorps, textePlan } from '@/lib/plans';
import { PlanChoisi } from '@/components/offres/PlanChoisi';

type Step = 'account' | 'box' | 'done';


// `offres` : OFFRES_PUBLIQUES, lue par la page serveur. Vrai : le plan de
// ?plan= (absent ou inconnu → box) est envoyé à create-box, qui le revalide.
// Faux (production) : corps de requête d'avant, sans plan.
export default function OnboardingPage({ offres }: { offres: boolean }) {
  const { t } = useLanguage();
  const planParam = useSearchParams().get('plan');
  const connexion = connexionHref(offres, planParam);
  // Avec les offres (#482 lot 7d) : plan rappelé, et « espace coach » au lieu
  // de « box » pour Coach et Coach+. Sans (production) : rien ne change.
  const plan = offres ? planDemande(planParam) : null;
  const base = t.funnel.onboarding;
  const o = estEspaceCoach(plan) ? { ...base, ...base.coach } : base;
  const [step, setStep] = useState<Step>('account');
  // Un compte existe déjà avec cet e-mail : le tunnel s'arrête et propose la
  // connexion. Il ne crée jamais de box pour un compte existant (issue #342) —
  // ce chemin est l'écran « Créer ma box » de l'espace athlète, session ouverte.
  const [accountExists, setAccountExists] = useState(false);
  const [checking, setChecking] = useState(false);

  // Account fields
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);

  // Box fields
  const [boxName, setBoxName] = useState('');
  const [boxAddress, setBoxAddress] = useState('');
  const [boxWebsite, setBoxWebsite] = useState('');
  const [boxContactEmail, setBoxContactEmail] = useState('');
  const [boxPhone, setBoxPhone] = useState('');
  const [boxGoogleMaps, setBoxGoogleMaps] = useState('');
  const [boxFoundedAt, setBoxFoundedAt] = useState('');
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // State
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Result
  const [result, setResult] = useState<{
    box_id: string;
    invite_code: string;
    trial_days: number;
  } | null>(null);

  function handleLogoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { setError(o.logoTooBig); return; }
    setLogoFile(file);
    setLogoPreview(URL.createObjectURL(file));
    setError(null);
  }

  function removeLogo() {
    setLogoFile(null);
    setLogoPreview(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function handleCreateBox() {
    if (!email || !password) { setError(o.credentialsRequired); return; }
    if (!boxName.trim()) { setError(o.boxNameRequired); return; }

    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/create-box', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          password,
          box_name: boxName,
          box_address: boxAddress,
          box_website: boxWebsite,
          box_contact_email: boxContactEmail,
          box_phone: boxPhone,
          box_google_maps: boxGoogleMaps,
          box_founded_at: boxFoundedAt || null,
          mode: 'signup',
          ...planDuCorps(offres, planParam),
        }),
      });
      const data = await res.json();

      if (data.already_exists && data.box_id) {
        window.location.href = `/pricing?box_id=${data.box_id}`;
        return;
      }

      if (!res.ok) {
        setError(data.error ?? o.createError);
        setLoading(false);
        return;
      }

      // Upload logo if selected
      if (logoFile && data.box_id) {
        try {
          const fd = new FormData();
          fd.append('box_id', data.box_id);
          fd.append('logo', logoFile);
          await fetch('/api/upload-box-logo', { method: 'POST', body: fd });
        } catch { /* logo upload failure is non-blocking */ }
      }

      setResult(data);
      setStep('done');
    } catch {
      setError(t.funnel.common.networkError);
    }
    setLoading(false);
  }

  return (
    <div className="min-h-screen bg-ax-background text-ax-text font-sans antialiased">
      <LandingHeader variant="funnel" />

      <div className="pt-12 pb-20 px-6 flex justify-center">
        <div className="w-full max-w-md">

          {/* Progress */}
          <div className="flex items-center gap-3 mb-8">
            {o.steps.map((label, i) => {
              const steps: Step[] = ['account', 'box', 'done'];
              const current = steps.indexOf(step);
              const isActive = i <= current;
              return (
                <div key={label} className="flex-1">
                  <div className={`h-1.5 rounded-full transition-colors ${isActive ? 'bg-ax-text' : 'bg-ax-border'}`} />
                  <p className={`text-[10px] font-bold mt-1.5 uppercase tracking-wider ${isActive ? 'text-ax-text' : 'text-ax-text-muted'}`}>
                    {label}
                  </p>
                </div>
              );
            })}
          </div>

          {plan && step !== 'done' && (
            <div className="mb-4">
              <PlanChoisi plan={plan} textes={o.planChoisi} />
            </div>
          )}

          {/* ── Step 1: Account ── */}
          {step === 'account' && (
            <div className="bg-ax-surface border border-ax-border rounded-ax-card p-8">
              <div className="flex items-center gap-3 mb-6">
                <div className="w-11 h-11 rounded-ax-card bg-ax-hover flex items-center justify-center">
                  <Mail size={20} className="text-ax-text" />
                </div>
                <div>
                  <h2 className="text-xl font-black">{o.signupTitle}</h2>
                  <p className="text-xs text-ax-text-muted">{o.stepLabel}1/3</p>
                </div>
              </div>

              {/* Le tunnel crée un compte neuf ; un compte existant se connecte
                  et crée sa box depuis son espace. */}
              <p className="text-xs text-ax-text-muted mb-6">
                {o.alreadyHaveAccount}{' '}
                <Link href={connexion} className="text-ax-text font-bold underline" data-testid="tunnel-se-connecter">
                  {o.signInInstead}
                </Link>
              </p>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-ax-text-secondary mb-1.5 uppercase tracking-wider">{t.funnel.common.email}</label>
                  <div className="relative">
                    <Mail size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ax-text-muted" />
                    <Input
                      type="email"
                      required
                      value={email}
                      onChange={e => { setEmail(e.target.value); setAccountExists(false); }}
                      placeholder={t.funnel.common.ownerEmailPlaceholder}
                      data-testid="tunnel-email"
                      className="pl-10"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ax-text-secondary mb-1.5 uppercase tracking-wider">{t.funnel.common.password}</label>
                  <div className="relative">
                    <Lock size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ax-text-muted" />
                    <Input
                      type={showPass ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className="pl-10 pr-10"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPass(!showPass)}
                      className="absolute right-3.5 top-1/2 -translate-y-1/2 text-ax-text-muted hover:text-ax-text"
                    >
                      {showPass ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                  <p className="text-[10px] text-ax-text-muted mt-1">{o.passwordHint}</p>
                </div>
              </div>

              {accountExists && (
                <div className="mt-6 rounded-ax-control border border-ax-warning bg-ax-warning-soft px-4 py-3 space-y-3" data-testid="tunnel-compte-existant">
                  <p className="text-sm text-ax-warning">{o.accountExists}</p>
                  <Link
                    href={connexion}
                    className="inline-flex items-center gap-2 bg-ax-text text-ax-background text-sm font-bold px-4 py-2.5 rounded-ax-control hover:brightness-110 transition-colors"
                    data-testid="tunnel-se-connecter-existant"
                  >
                    {o.signInInstead} <ChevronRight size={14} />
                  </Link>
                </div>
              )}

              <Button
                onClick={async () => {
                  if (!email || !password) { setError(o.fillAll); return; }
                  if (password.length < 6) { setError(o.passwordTooShort); return; }
                  setError(null);
                  setChecking(true);
                  try {
                    // L'e-mail est vérifié dès la première étape : un compte
                    // existant n'entre pas dans la création de box.
                    const res = await fetch('/api/create-box', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ mode: 'check', email }),
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok) { setError(data.error ?? t.funnel.common.networkError); return; }
                    if (data.exists) { setAccountExists(true); return; }
                    setStep('box');
                  } catch {
                    setError(t.funnel.common.networkError);
                  } finally {
                    setChecking(false);
                  }
                }}
                disabled={checking || accountExists}
                data-testid="tunnel-continuer"
                variant="ax-white"
                className="w-full mt-6"
              >
                {checking ? <Loader2 size={16} className="animate-spin" /> : <>{o.continue} <ChevronRight size={16} /></>}
              </Button>

              {error && (
                <div className="flex items-center gap-2 bg-ax-danger-soft border border-ax-danger rounded-ax-control px-4 py-3 mt-4">
                  <AlertCircle size={15} className="text-ax-danger shrink-0" />
                  <p className="text-sm text-ax-danger">{error}</p>
                </div>
              )}
            </div>
          )}

          {/* ── Step 2: Box ── */}
          {step === 'box' && (
            <div className="bg-ax-surface border border-ax-border rounded-ax-card p-8">
              <button
                onClick={() => setStep('account')}
                className="flex items-center gap-1 text-sm text-ax-text-muted hover:text-ax-text mb-4 transition-colors"
              >
                <ArrowLeft size={14} /> {t.funnel.common.back}
              </button>

              <div className="flex items-center gap-3 mb-6">
                <div className="w-11 h-11 rounded-ax-card bg-ax-hover flex items-center justify-center">
                  <Building2 size={20} className="text-ax-text" />
                </div>
                <div>
                  <h2 className="text-xl font-black">{o.boxTitle}</h2>
                  <p className="text-xs text-ax-text-muted">{o.stepLabel}2/3</p>
                </div>
              </div>

              <div className="space-y-4">
                {/* Logo upload */}
                <div>
                  <label className="block text-xs font-semibold text-ax-text-secondary mb-1.5 uppercase tracking-wider">
                    {o.logoLabel} ({t.funnel.common.optional})
                  </label>
                  <p className="text-[10px] text-ax-text-muted mb-2">{o.logoHint}</p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/jpg,image/webp"
                    onChange={handleLogoChange}
                    className="hidden"
                  />
                  <div className="flex items-center gap-4">
                    {logoPreview ? (
                      <div className="relative">
                        <img
                          src={logoPreview}
                          alt="Logo preview"
                          className="w-16 h-16 rounded-ax-card object-cover border border-ax-border"
                        />
                        <button
                          type="button"
                          onClick={removeLogo}
                          className="absolute -top-1.5 -right-1.5 w-5 h-5 bg-ax-danger rounded-full flex items-center justify-center hover:brightness-110 transition-colors"
                        >
                          <X size={10} className="text-ax-text" />
                        </button>
                      </div>
                    ) : (
                      <div className="w-16 h-16 rounded-ax-card border-2 border-dashed border-ax-border flex items-center justify-center">
                        <Building2 size={22} className="text-ax-text-muted" />
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="flex items-center gap-2 bg-ax-hover border border-ax-border text-ax-text font-bold text-xs px-4 py-2.5 rounded-ax-control hover:border-ax-input-border transition-colors"
                    >
                      <ImagePlus size={14} />
                      {logoPreview ? o.logoChange : o.logoAdd}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-ax-text-secondary mb-1.5 uppercase tracking-wider">
                    {o.boxName}
                  </label>
                  <Input
                    type="text"
                    required
                    value={boxName}
                    onChange={e => setBoxName(e.target.value)}
                    placeholder={o.boxNamePlaceholder}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ax-text-secondary mb-1.5 uppercase tracking-wider">
                    {o.address}
                  </label>
                  <div className="relative">
                    <MapPin size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ax-text-muted" />
                    <Input
                      type="text"
                      value={boxAddress}
                      onChange={e => setBoxAddress(e.target.value)}
                      placeholder={o.addressPlaceholder}
                      className="pl-10"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ax-text-secondary mb-1.5 uppercase tracking-wider">
                    {o.website}
                  </label>
                  <div className="relative">
                    <Globe size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ax-text-muted" />
                    <Input
                      type="url"
                      value={boxWebsite}
                      onChange={e => setBoxWebsite(e.target.value)}
                      placeholder="https://www.mabox.com"
                      className="pl-10"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ax-text-secondary mb-1.5 uppercase tracking-wider">
                    {o.contactEmail}
                  </label>
                  <div className="relative">
                    <Mail size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ax-text-muted" />
                    <Input
                      type="email"
                      value={boxContactEmail}
                      onChange={e => setBoxContactEmail(e.target.value)}
                      placeholder="contact@mabox.com"
                      className="pl-10"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ax-text-secondary mb-1.5 uppercase tracking-wider">
                    {o.phone}
                  </label>
                  <div className="relative">
                    <Phone size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ax-text-muted" />
                    <Input
                      type="tel"
                      value={boxPhone}
                      onChange={e => setBoxPhone(e.target.value)}
                      placeholder="+33600000000"
                      className="pl-10"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ax-text-secondary mb-1.5 uppercase tracking-wider">
                    {o.mapsLink}
                  </label>
                  <div className="relative">
                    <MapPin size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ax-text-muted" />
                    <Input
                      type="url"
                      value={boxGoogleMaps}
                      onChange={e => setBoxGoogleMaps(e.target.value)}
                      placeholder="https://maps.app.goo.gl/..."
                      className="pl-10"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ax-text-secondary mb-1.5 uppercase tracking-wider">
                    {o.foundedAt}
                  </label>
                  <div className="relative">
                    <Calendar size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ax-text-muted" />
                    <Input
                      type="date"
                      value={boxFoundedAt}
                      onChange={e => setBoxFoundedAt(e.target.value)}
                      className="pl-10"
                    />
                  </div>
                </div>
              </div>

              {/* Recap */}
              <div className="bg-ax-hover border border-ax-border rounded-ax-control p-4 mt-5">
                <p className="text-xs text-ax-text-muted font-bold uppercase tracking-wider mb-2">{o.recap}</p>
                <div className="space-y-1.5">
                  <p className="text-sm text-ax-text"><span className="text-ax-text-muted">{o.recapEmail}</span> {email}</p>
                  <p className="text-sm text-ax-text"><span className="text-ax-text-muted">{o.recapBox}</span> {boxName || '—'}</p>
                  {boxAddress && <p className="text-sm text-ax-text"><span className="text-ax-text-muted">{o.recapAddress}</span> {boxAddress}</p>}
                  {boxPhone && <p className="text-sm text-ax-text"><span className="text-ax-text-muted">{o.recapPhone}</span> {boxPhone}</p>}

                </div>
              </div>

              <Button onClick={handleCreateBox} disabled={loading || !boxName.trim()} variant="ax-white" className="w-full mt-6">
                {loading ? (
                  <Loader2 size={18} className="animate-spin" />
                ) : (
                  <>
                    <Building2 size={16} />
                    {o.createCta}
                    <ChevronRight size={16} />
                  </>
                )}
              </Button>

              {error && (
                <div className="flex items-center gap-2 bg-ax-danger-soft border border-ax-danger rounded-ax-control px-4 py-3 mt-4">
                  <AlertCircle size={15} className="text-ax-danger shrink-0" />
                  <p className="text-sm text-ax-danger">{error}</p>
                </div>
              )}
            </div>
          )}

          {/* ── Step 3: Done ── */}
          {step === 'done' && result && (
            <div className="bg-ax-surface border border-ax-border rounded-ax-card p-8 text-center">
              <div className="w-16 h-16 rounded-ax-panel bg-ax-success-soft flex items-center justify-center mx-auto mb-5">
                <Check size={32} className="text-ax-success" />
              </div>

              <h2 className="text-2xl font-black mb-2">{o.doneTitle}</h2>

              <div className="bg-ax-success-soft border border-ax-success rounded-ax-control px-4 py-3 mb-5">
                <p className="text-sm font-bold text-ax-success">{o.trialTitle}</p>
                <p className="text-xs text-ax-text-secondary mt-1">
                  {o.trialBefore}<strong className="text-ax-text">{result.trial_days}{o.trialDays}</strong>{o.trialAfter}
                </p>
              </div>

              <div className="bg-ax-hover border border-ax-border rounded-ax-control p-4 mb-6 text-left">
                <p className="text-xs text-ax-text-muted font-bold uppercase tracking-wider mb-3">{o.infoTitle}</p>
                <div className="space-y-2">
                  <p className="text-sm"><span className="text-ax-text-muted">{o.inviteCode}</span>{' '}
                    <span className="font-mono font-bold text-ax-text text-base">{result.invite_code}</span>
                  </p>
                  <p className="text-xs text-ax-text-muted">{o.inviteHint}</p>
                  <div className="border-t border-ax-border my-2" />
                  {plan && (
                    <p className="text-xs text-ax-text-muted" data-testid="tunnel-plan-termine">
                      <span className="text-ax-text-secondary font-semibold">{o.planChoisi.doneLabel}</span> {textePlan(o.planChoisi.doneValue, plan)}
                    </p>
                  )}
                  <p className="text-xs text-ax-text-muted">
                    <span className="text-ax-text-secondary font-semibold">{o.recapEmail}</span> {email}
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <Link
                  href="/login"
                  className="w-full flex items-center justify-center gap-2 bg-ax-text text-ax-background font-bold py-3.5 rounded-ax-control hover:brightness-110 transition-colors text-sm"
                >
                  {o.accessCta}
                  <ChevronRight size={16} />
                </Link>
                <p className="text-[10px] text-ax-text-muted mt-3">{o.billingHint}</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
